pub const MAGIC: [u8; 2] = [0x44, 0x57]; // "DW"
pub const HEADER_LEN: usize = 7; // 2 magic + 1 flags + 4 length
pub const TRAILER_LEN: usize = 4; // 4 CRC32
pub const ALLOWED_FLAGS_MASK: u8 = 0x03;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedFrame {
    pub flags: u8,
    pub payload: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    InvalidConfig,
    InvalidMagic,
    InvalidFlags { flags: u8 },
    FrameTooLarge { length: u32, max_size: u32 },
    ChecksumMismatch { expected: u32, actual: u32 },
    UnexpectedEof { buffered: usize },
    DecoderPoisoned,
}

/// Standard IEEE 802.3 CRC-32 (polynomial 0xEDB88320).
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

pub fn encode_frame(payload: &[u8], flags: u8, max_frame_size: u32) -> Result<Vec<u8>, FrameError> {
    if (flags & !ALLOWED_FLAGS_MASK) != 0 {
        return Err(FrameError::InvalidFlags { flags });
    }
    let len = u32::try_from(payload.len()).map_err(|_| FrameError::FrameTooLarge {
        length: u32::MAX,
        max_size: max_frame_size,
    })?;
    if len > max_frame_size {
        return Err(FrameError::FrameTooLarge {
            length: len,
            max_size: max_frame_size,
        });
    }
    let mut frame = Vec::with_capacity(HEADER_LEN + payload.len() + TRAILER_LEN);
    frame.extend_from_slice(&MAGIC);
    frame.push(flags);
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(payload);
    let checksum = crc32(&frame);
    frame.extend_from_slice(&checksum.to_be_bytes());
    Ok(frame)
}

#[derive(Debug, Clone)]
pub struct FrameDecoder {
    max_frame_size: u32,
    buf: Vec<u8>,
    offset: usize,
    poisoned: bool,
}

impl FrameDecoder {
    pub fn new(max_frame_size: u32) -> Self {
        Self {
            max_frame_size,
            buf: Vec::new(),
            offset: 0,
            poisoned: false,
        }
    }

    pub fn buffered_bytes(&self) -> usize {
        self.buf.len() - self.offset
    }

    pub fn is_poisoned(&self) -> bool {
        self.poisoned
    }

    pub fn reset(&mut self) {
        self.buf.clear();
        self.offset = 0;
        self.poisoned = false;
    }

    fn compact(&mut self) {
        if self.offset == 0 {
            return;
        }
        if self.offset >= self.buf.len() {
            self.buf.clear();
            self.offset = 0;
        } else if self.offset >= 4096 || self.offset * 2 >= self.buf.len() {
            self.buf.drain(..self.offset);
            self.offset = 0;
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<DecodedFrame>, FrameError> {
        if self.poisoned {
            return Err(FrameError::DecoderPoisoned);
        }
        if !chunk.is_empty() {
            self.buf.extend_from_slice(chunk);
        }
        let mut frames = Vec::new();

        loop {
            let avail = self.buf.len() - self.offset;
            if avail < 2 {
                break;
            }
            let slice = &self.buf[self.offset..];
            if slice[0] != MAGIC[0] || slice[1] != MAGIC[1] {
                self.poisoned = true;
                return Err(FrameError::InvalidMagic);
            }
            if avail < 3 {
                break;
            }
            let flags = slice[2];
            if (flags & !ALLOWED_FLAGS_MASK) != 0 {
                self.poisoned = true;
                return Err(FrameError::InvalidFlags { flags });
            }
            if avail < HEADER_LEN {
                break;
            }
            let length = u32::from_be_bytes([slice[3], slice[4], slice[5], slice[6]]);
            if length > self.max_frame_size {
                self.poisoned = true;
                return Err(FrameError::FrameTooLarge {
                    length,
                    max_size: self.max_frame_size,
                });
            }
            let total_len = HEADER_LEN + (length as usize) + TRAILER_LEN;
            if avail < total_len {
                break;
            }
            let body_end = HEADER_LEN + (length as usize);
            let expected = crc32(&slice[..body_end]);
            let actual = u32::from_be_bytes([
                slice[body_end],
                slice[body_end + 1],
                slice[body_end + 2],
                slice[body_end + 3],
            ]);
            if expected != actual {
                self.poisoned = true;
                return Err(FrameError::ChecksumMismatch { expected, actual });
            }
            let payload = slice[HEADER_LEN..body_end].to_vec();
            frames.push(DecodedFrame { flags, payload });
            self.offset += total_len;
        }

        self.compact();
        Ok(frames)
    }

    pub fn finish(&mut self) -> Result<(), FrameError> {
        if self.poisoned {
            return Err(FrameError::DecoderPoisoned);
        }
        let rem = self.buffered_bytes();
        if rem > 0 {
            self.poisoned = true;
            return Err(FrameError::UnexpectedEof { buffered: rem });
        }
        Ok(())
    }
}
