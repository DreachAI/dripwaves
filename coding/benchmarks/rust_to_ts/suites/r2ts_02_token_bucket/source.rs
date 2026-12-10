#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BucketConfig {
    pub capacity: u64,
    pub refill_per_sec: u64,
    pub initial_tokens: Option<u64>,
    pub start_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BucketError {
    InvalidCapacity,
    InvalidRefillRate,
    InitialExceedsCapacity,
    ZeroCost,
    ExceedsCapacity,
    ClockWentBackwards,
    OutOfRange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcquireOutcome {
    Allowed {
        remaining_tokens: u64,
    },
    Limited {
        retry_after_ms: u64,
        available_tokens: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenBucket {
    capacity: u64,
    capacity_milli: u128,
    refill_per_sec: u128,
    tokens_milli: u128,
    last_refill_ms: u64,
}

impl TokenBucket {
    pub fn new(config: BucketConfig) -> Result<Self, BucketError> {
        if config.capacity == 0 {
            return Err(BucketError::InvalidCapacity);
        }
        if config.refill_per_sec == 0 {
            return Err(BucketError::InvalidRefillRate);
        }
        let initial = config.initial_tokens.unwrap_or(config.capacity);
        if initial > config.capacity {
            return Err(BucketError::InitialExceedsCapacity);
        }
        let capacity_milli = (config.capacity as u128) * 1_000;
        let tokens_milli = (initial as u128) * 1_000;
        Ok(Self {
            capacity: config.capacity,
            capacity_milli,
            refill_per_sec: config.refill_per_sec as u128,
            tokens_milli,
            last_refill_ms: config.start_ms,
        })
    }

    fn refill(&mut self, now_ms: u64) -> Result<(), BucketError> {
        if now_ms < self.last_refill_ms {
            return Err(BucketError::ClockWentBackwards);
        }
        let elapsed_ms = (now_ms - self.last_refill_ms) as u128;
        if elapsed_ms > 0 {
            // refill_per_sec tokens / 1000ms == refill_per_sec milli-tokens / 1ms.
            let added = elapsed_ms.saturating_mul(self.refill_per_sec);
            self.tokens_milli = self.tokens_milli.saturating_add(added).min(self.capacity_milli);
            self.last_refill_ms = now_ms;
        }
        Ok(())
    }

    pub fn available(&mut self, now_ms: u64) -> Result<u64, BucketError> {
        self.refill(now_ms)?;
        Ok((self.tokens_milli / 1_000) as u64)
    }

    pub fn try_acquire(&mut self, cost: u64, now_ms: u64) -> Result<AcquireOutcome, BucketError> {
        if cost == 0 {
            return Err(BucketError::ZeroCost);
        }
        if cost > self.capacity {
            return Err(BucketError::ExceedsCapacity);
        }
        self.refill(now_ms)?;
        let cost_milli = (cost as u128) * 1_000;
        if self.tokens_milli >= cost_milli {
            self.tokens_milli -= cost_milli;
            Ok(AcquireOutcome::Allowed {
                remaining_tokens: (self.tokens_milli / 1_000) as u64,
            })
        } else {
            let deficit_milli = cost_milli - self.tokens_milli;
            let wait = (deficit_milli + self.refill_per_sec - 1) / self.refill_per_sec;
            let retry_after_ms = u64::try_from(wait).unwrap_or(u64::MAX);
            Ok(AcquireOutcome::Limited {
                retry_after_ms,
                available_tokens: (self.tokens_milli / 1_000) as u64,
            })
        }
    }

    pub fn time_until_full_ms(&mut self, now_ms: u64) -> Result<u64, BucketError> {
        self.refill(now_ms)?;
        let deficit = self.capacity_milli - self.tokens_milli;
        if deficit == 0 {
            return Ok(0);
        }
        let wait = (deficit + self.refill_per_sec - 1) / self.refill_per_sec;
        Ok(u64::try_from(wait).unwrap_or(u64::MAX))
    }
}
