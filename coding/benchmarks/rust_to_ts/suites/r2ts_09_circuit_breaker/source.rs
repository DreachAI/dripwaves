use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BreakerConfig {
    pub window_ms: u64,
    pub min_calls: usize,
    pub failure_rate_bps: u32, // 1..=10_000 (e.g. 5000 = 50.00%)
    pub base_open_ms: u64,
    pub max_open_ms: u64,
    pub half_open_max_calls: usize,
    pub jitter_seed: u64,
    pub start_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BreakerError {
    InvalidConfig,
    ClockWentBackwards,
    OutOfRange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BreakerState {
    Closed,
    Open {
        opened_at_ms: u64,
        next_attempt_at_ms: u64,
        consecutive_opens: u32,
    },
    HalfOpen {
        in_flight: usize,
        successes: usize,
        consecutive_opens: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BreakerSnapshot {
    pub state: BreakerState,
    pub window_total: usize,
    pub window_failures: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllowDecision {
    Allowed {
        state: BreakerState,
    },
    Rejected {
        retry_after_ms: u64,
        state: BreakerState,
    },
}

#[derive(Debug, Clone)]
pub struct CircuitBreaker {
    config: BreakerConfig,
    state: BreakerState,
    window: VecDeque<(u64, bool)>, // (timestamp_ms, is_failure)
    window_failures: usize,
    rng_state: u64,
    last_ms: u64,
}

fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

impl CircuitBreaker {
    pub fn new(config: BreakerConfig) -> Result<Self, BreakerError> {
        if config.window_ms == 0
            || config.min_calls == 0
            || config.failure_rate_bps == 0
            || config.failure_rate_bps > 10_000
            || config.base_open_ms == 0
            || config.max_open_ms < config.base_open_ms
            || config.half_open_max_calls == 0
        {
            return Err(BreakerError::InvalidConfig);
        }
        Ok(Self {
            config,
            state: BreakerState::Closed,
            window: VecDeque::new(),
            window_failures: 0,
            rng_state: config.jitter_seed,
            last_ms: config.start_ms,
        })
    }

    fn advance_clock(&mut self, now_ms: u64) -> Result<(), BreakerError> {
        if now_ms < self.last_ms {
            return Err(BreakerError::ClockWentBackwards);
        }
        self.last_ms = now_ms;
        self.prune_window(now_ms);
        if let BreakerState::Open {
            next_attempt_at_ms,
            consecutive_opens,
            ..
        } = self.state
        {
            if now_ms >= next_attempt_at_ms {
                self.state = BreakerState::HalfOpen {
                    in_flight: 0,
                    successes: 0,
                    consecutive_opens,
                };
            }
        }
        Ok(())
    }

    fn prune_window(&mut self, now_ms: u64) {
        let cutoff = now_ms.saturating_sub(self.config.window_ms);
        while let Some(&(ts, is_fail)) = self.window.front() {
            if ts <= cutoff {
                self.window.pop_front();
                if is_fail {
                    self.window_failures -= 1;
                }
            } else {
                break;
            }
        }
    }

    fn compute_backoff_ms(&mut self, consecutive_opens: u32) -> u64 {
        let shift = consecutive_opens.saturating_sub(1).min(30);
        let mult = 1u128 << shift;
        let raw = ((self.config.base_open_ms as u128) * mult).min(self.config.max_open_ms as u128)
            as u64;
        let half = raw / 2;
        let rand = splitmix64(&mut self.rng_state);
        let jitter = if half == 0 {
            0
        } else {
            rand % (half + 1)
        };
        half.saturating_add(jitter).min(raw)
    }

    fn trip_open(&mut self, now_ms: u64, consecutive_opens: u32) {
        let delay = self.compute_backoff_ms(consecutive_opens);
        let next_attempt_at_ms = now_ms.saturating_add(delay);
        self.window.clear();
        self.window_failures = 0;
        self.state = BreakerState::Open {
            opened_at_ms: now_ms,
            next_attempt_at_ms,
            consecutive_opens,
        };
    }

    pub fn allow_request(&mut self, now_ms: u64) -> Result<AllowDecision, BreakerError> {
        self.advance_clock(now_ms)?;
        match self.state {
            BreakerState::Closed => Ok(AllowDecision::Allowed { state: self.state }),
            BreakerState::Open {
                next_attempt_at_ms, ..
            } => Ok(AllowDecision::Rejected {
                retry_after_ms: next_attempt_at_ms.saturating_sub(now_ms),
                state: self.state,
            }),
            BreakerState::HalfOpen {
                in_flight,
                successes,
                consecutive_opens,
            } => {
                if in_flight + successes < self.config.half_open_max_calls {
                    self.state = BreakerState::HalfOpen {
                        in_flight: in_flight + 1,
                        successes,
                        consecutive_opens,
                    };
                    Ok(AllowDecision::Allowed { state: self.state })
                } else {
                    Ok(AllowDecision::Rejected {
                        retry_after_ms: 0,
                        state: self.state,
                    })
                }
            }
        }
    }

    pub fn record_success(&mut self, now_ms: u64) -> Result<BreakerSnapshot, BreakerError> {
        self.advance_clock(now_ms)?;
        match self.state {
            BreakerState::Closed => {
                self.window.push_back((now_ms, false));
            }
            BreakerState::HalfOpen {
                in_flight,
                successes,
                consecutive_opens,
            } => {
                let next_in_flight = in_flight.saturating_sub(1);
                let next_successes = successes + 1;
                if next_successes >= self.config.half_open_max_calls {
                    self.state = BreakerState::Closed;
                    self.window.clear();
                    self.window_failures = 0;
                } else {
                    self.state = BreakerState::HalfOpen {
                        in_flight: next_in_flight,
                        successes: next_successes,
                        consecutive_opens,
                    };
                }
            }
            BreakerState::Open { .. } => {}
        }
        Ok(self.current_snapshot())
    }

    pub fn record_failure(&mut self, now_ms: u64) -> Result<BreakerSnapshot, BreakerError> {
        self.advance_clock(now_ms)?;
        match self.state {
            BreakerState::Closed => {
                self.window.push_back((now_ms, true));
                self.window_failures += 1;
                let total = self.window.len();
                if total >= self.config.min_calls
                    && (self.window_failures as u128) * 10_000
                        >= (total as u128) * (self.config.failure_rate_bps as u128)
                {
                    self.trip_open(now_ms, 1);
                }
            }
            BreakerState::HalfOpen {
                consecutive_opens, ..
            } => {
                self.trip_open(now_ms, consecutive_opens.saturating_add(1));
            }
            BreakerState::Open { .. } => {}
        }
        Ok(self.current_snapshot())
    }

    pub fn snapshot(&mut self, now_ms: u64) -> Result<BreakerSnapshot, BreakerError> {
        self.advance_clock(now_ms)?;
        Ok(self.current_snapshot())
    }

    fn current_snapshot(&self) -> BreakerSnapshot {
        BreakerSnapshot {
            state: self.state,
            window_total: self.window.len(),
            window_failures: self.window_failures,
        }
    }
}
