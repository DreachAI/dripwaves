#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VarintError {
    Truncated,
    Overflow,
    NonCanonical,
    OutOfBounds,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecodeResult<T> {
    pub value: T,
    pub bytes_read: usize,
}

pub fn encode_u64(mut value: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(10);
    loop {
        let mut byte = (value & 0x7F) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
    out
}

pub fn decode_u64(bytes: &[u8], offset: usize) -> Result<DecodeResult<u64>, VarintError> {
    if offset > bytes.len() {
        return Err(VarintError::OutOfBounds);
    }
    let slice = &bytes[offset..];
    if slice.is_empty() {
        return Err(VarintError::Truncated);
    }
    let mut result: u64 = 0;
    let mut shift: u32 = 0;
    for (idx, &byte) in slice.iter().enumerate() {
        let payload = (byte & 0x7F) as u64;
        if idx == 9 {
            if byte > 0x01 {
                return Err(VarintError::Overflow);
            }
            if byte == 0x00 {
                return Err(VarintError::NonCanonical);
            }
            result |= payload << 63;
            return Ok(DecodeResult {
                value: result,
                bytes_read: 10,
            });
        }
        result |= payload << shift;
        if (byte & 0x80) == 0 {
            if idx > 0 && byte == 0x00 {
                return Err(VarintError::NonCanonical);
            }
            return Ok(DecodeResult {
                value: result,
                bytes_read: idx + 1,
            });
        }
        shift += 7;
    }
    Err(VarintError::Truncated)
}

pub fn zigzag_encode_i64(value: i64) -> u64 {
    ((value << 1) ^ (value >> 63)) as u64
}

pub fn zigzag_decode_i64(encoded: u64) -> i64 {
    ((encoded >> 1) as i64) ^ (-((encoded & 1) as i64))
}

pub fn encode_i64(value: i64) -> Vec<u8> {
    encode_u64(zigzag_encode_i64(value))
}

pub fn decode_i64(bytes: &[u8], offset: usize) -> Result<DecodeResult<i64>, VarintError> {
    let decoded = decode_u64(bytes, offset)?;
    Ok(DecodeResult {
        value: zigzag_decode_i64(decoded.value),
        bytes_read: decoded.bytes_read,
    })
}

pub fn encode_many_u64(values: &[u64]) -> Vec<u8> {
    let mut out = Vec::new();
    for &v in values {
        out.extend_from_slice(&encode_u64(v));
    }
    out
}

pub fn decode_all_u64(bytes: &[u8]) -> Result<Vec<u64>, VarintError> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < bytes.len() {
        let res = decode_u64(bytes, pos)?;
        out.push(res.value);
        pos += res.bytes_read;
    }
    Ok(out)
}
