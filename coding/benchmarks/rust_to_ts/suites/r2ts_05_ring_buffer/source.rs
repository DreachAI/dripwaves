#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverflowPolicy {
    Reject,
    Overwrite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RingError {
    ZeroCapacity,
    BufferFull,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushOutcome<T> {
    Pushed,
    Overwritten { evicted: T },
}

#[derive(Debug, Clone)]
pub struct RingBuffer<T> {
    buf: Vec<Option<T>>,
    head: usize,
    len: usize,
    capacity: usize,
    policy: OverflowPolicy,
}

impl<T> RingBuffer<T> {
    pub fn new(capacity: usize, policy: OverflowPolicy) -> Result<Self, RingError> {
        if capacity == 0 {
            return Err(RingError::ZeroCapacity);
        }
        let mut buf = Vec::with_capacity(capacity);
        for _ in 0..capacity {
            buf.push(None);
        }
        Ok(Self {
            buf,
            head: 0,
            len: 0,
            capacity,
            policy,
        })
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn is_full(&self) -> bool {
        self.len == self.capacity
    }

    pub fn push(&mut self, item: T) -> Result<PushOutcome<T>, RingError> {
        if self.len == self.capacity {
            match self.policy {
                OverflowPolicy::Reject => return Err(RingError::BufferFull),
                OverflowPolicy::Overwrite => {
                    let evicted = self.buf[self.head].replace(item).expect("full slot");
                    self.head = (self.head + 1) % self.capacity;
                    return Ok(PushOutcome::Overwritten { evicted });
                }
            }
        }
        let tail = (self.head + self.len) % self.capacity;
        self.buf[tail] = Some(item);
        self.len += 1;
        Ok(PushOutcome::Pushed)
    }

    pub fn pop(&mut self) -> Option<T> {
        if self.len == 0 {
            return None;
        }
        let item = self.buf[self.head].take();
        self.head = (self.head + 1) % self.capacity;
        self.len -= 1;
        item
    }

    pub fn peek(&self) -> Option<&T> {
        if self.len == 0 {
            None
        } else {
            self.buf[self.head].as_ref()
        }
    }

    pub fn peek_back(&self) -> Option<&T> {
        if self.len == 0 {
            None
        } else {
            let idx = (self.head + self.len - 1) % self.capacity;
            self.buf[idx].as_ref()
        }
    }

    pub fn get(&self, index: usize) -> Option<&T> {
        if index >= self.len {
            None
        } else {
            let idx = (self.head + index) % self.capacity;
            self.buf[idx].as_ref()
        }
    }

    pub fn drain(&mut self, max_count: Option<usize>) -> Vec<T> {
        let count = match max_count {
            Some(m) => m.min(self.len),
            None => self.len,
        };
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            if let Some(item) = self.pop() {
                out.push(item);
            }
        }
        out
    }

    pub fn clear(&mut self) {
        while self.pop().is_some() {}
        self.head = 0;
    }
}

impl<T: Clone> RingBuffer<T> {
    pub fn to_vec(&self) -> Vec<T> {
        let mut out = Vec::with_capacity(self.len);
        for i in 0..self.len {
            if let Some(v) = self.get(i) {
                out.push(v.clone());
            }
        }
        out
    }
}
