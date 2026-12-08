use std::collections::{BTreeMap, BTreeSet, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum HttpMethod {
    Delete,
    Get,
    Head,
    Options,
    Patch,
    Post,
    Put,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteError {
    InvalidPath,
    EmptyParamName,
    WildcardNotTerminal,
    DuplicateParamName,
    ParamNameConflict,
    DuplicateRoute,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MatchOutcome {
    Matched {
        handler_id: String,
        params: BTreeMap<String, String>,
    },
    MethodNotAllowed {
        allowed: Vec<HttpMethod>,
    },
    NotFound,
}

#[derive(Debug, Default, Clone)]
struct TrieNode {
    static_children: BTreeMap<String, TrieNode>,
    param_child: Option<(String, Box<TrieNode>)>,
    wildcard_child: Option<(String, BTreeMap<HttpMethod, String>)>,
    handlers: BTreeMap<HttpMethod, String>,
}

#[derive(Debug, Default, Clone)]
pub struct Router {
    root: TrieNode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Segment<'a> {
    Static(&'a str),
    Param(&'a str),
    Wildcard(&'a str),
}

fn split_pattern(pattern: &str) -> Result<Vec<Segment<'_>>, RouteError> {
    if !pattern.starts_with('/') {
        return Err(RouteError::InvalidPath);
    }
    if pattern == "/" {
        return Ok(Vec::new());
    }
    let raw_parts: Vec<&str> = pattern[1..].split('/').collect();
    let mut seen_params = HashSet::new();
    let mut segments = Vec::with_capacity(raw_parts.len());

    for (idx, part) in raw_parts.iter().enumerate() {
        let is_last = idx + 1 == raw_parts.len();
        if let Some(name) = part.strip_prefix(':') {
            if name.is_empty() || name.contains(':') || name.contains('*') {
                return Err(RouteError::EmptyParamName);
            }
            if !seen_params.insert(name) {
                return Err(RouteError::DuplicateParamName);
            }
            segments.push(Segment::Param(name));
        } else if let Some(name) = part.strip_prefix('*') {
            if !is_last {
                return Err(RouteError::WildcardNotTerminal);
            }
            if name.is_empty() || name.contains(':') || name.contains('*') {
                return Err(RouteError::EmptyParamName);
            }
            if !seen_params.insert(name) {
                return Err(RouteError::DuplicateParamName);
            }
            segments.push(Segment::Wildcard(name));
        } else {
            if part.contains(':') || part.contains('*') {
                return Err(RouteError::InvalidPath);
            }
            segments.push(Segment::Static(part));
        }
    }
    Ok(segments)
}

fn strip_query(path: &str) -> &str {
    match path.split_once('?') {
        Some((p, _)) => p,
        None => path,
    }
}

fn split_request_path(path: &str) -> Option<Vec<&str>> {
    let clean = strip_query(path);
    if !clean.starts_with('/') {
        return None;
    }
    if clean == "/" {
        return Some(Vec::new());
    }
    Some(clean[1..].split('/').collect())
}

impl Router {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(
        &mut self,
        method: HttpMethod,
        pattern: &str,
        handler_id: &str,
    ) -> Result<(), RouteError> {
        let segments = split_pattern(pattern)?;
        let mut node = &mut self.root;
        for seg in segments {
            match seg {
                Segment::Static(s) => {
                    node = node.static_children.entry(s.to_string()).or_default();
                }
                Segment::Param(name) => {
                    if let Some((existing, _)) = &node.param_child {
                        if existing != name {
                            return Err(RouteError::ParamNameConflict);
                        }
                    } else {
                        node.param_child = Some((name.to_string(), Box::new(TrieNode::default())));
                    }
                    node = &mut node.param_child.as_mut().unwrap().1;
                }
                Segment::Wildcard(name) => {
                    if let Some((existing, handlers)) = &mut node.wildcard_child {
                        if existing != name {
                            return Err(RouteError::ParamNameConflict);
                        }
                        if handlers.contains_key(&method) {
                            return Err(RouteError::DuplicateRoute);
                        }
                        handlers.insert(method, handler_id.to_string());
                    } else {
                        let mut handlers = BTreeMap::new();
                        handlers.insert(method, handler_id.to_string());
                        node.wildcard_child = Some((name.to_string(), handlers));
                    }
                    return Ok(());
                }
            }
        }
        if node.handlers.contains_key(&method) {
            return Err(RouteError::DuplicateRoute);
        }
        node.handlers.insert(method, handler_id.to_string());
        Ok(())
    }

    pub fn match_route(&self, method: HttpMethod, path: &str) -> MatchOutcome {
        let Some(parts) = split_request_path(path) else {
            return MatchOutcome::NotFound;
        };
        let mut params = Vec::new();
        if let Some(handler_id) = Self::search_method(&self.root, &parts, 0, method, &mut params) {
            let mut map = BTreeMap::new();
            for (k, v) in params {
                map.insert(k, v);
            }
            return MatchOutcome::Matched {
                handler_id,
                params: map,
            };
        }
        let mut allowed = BTreeSet::new();
        Self::collect_allowed(&self.root, &parts, 0, &mut allowed);
        if !allowed.is_empty() {
            return MatchOutcome::MethodNotAllowed {
                allowed: allowed.into_iter().collect(),
            };
        }
        MatchOutcome::NotFound
    }

    fn search_method(
        node: &TrieNode,
        parts: &[&str],
        idx: usize,
        method: HttpMethod,
        params: &mut Vec<(String, String)>,
    ) -> Option<String> {
        if idx == parts.len() {
            return node.handlers.get(&method).cloned();
        }
        let seg = parts[idx];
        // 1. Static priority
        if let Some(child) = node.static_children.get(seg) {
            if let Some(found) = Self::search_method(child, parts, idx + 1, method, params) {
                return Some(found);
            }
        }
        // 2. Param priority (non-empty segment only)
        if !seg.is_empty() {
            if let Some((name, child)) = &node.param_child {
                params.push((name.clone(), seg.to_string()));
                if let Some(found) = Self::search_method(child, parts, idx + 1, method, params) {
                    return Some(found);
                }
                params.pop();
            }
        }
        // 3. Wildcard priority (lowest; consumes rest of path joined by '/')
        if let Some((name, handlers)) = &node.wildcard_child {
            if let Some(handler) = handlers.get(&method) {
                params.push((name.clone(), parts[idx..].join("/")));
                return Some(handler.clone());
            }
        }
        None
    }

    fn collect_allowed(
        node: &TrieNode,
        parts: &[&str],
        idx: usize,
        allowed: &mut BTreeSet<HttpMethod>,
    ) {
        if idx == parts.len() {
            for &m in node.handlers.keys() {
                allowed.insert(m);
            }
            return;
        }
        let seg = parts[idx];
        if let Some(child) = node.static_children.get(seg) {
            Self::collect_allowed(child, parts, idx + 1, allowed);
        }
        if !seg.is_empty() {
            if let Some((_, child)) = &node.param_child {
                Self::collect_allowed(child, parts, idx + 1, allowed);
            }
        }
        if let Some((_, handlers)) = &node.wildcard_child {
            for &m in handlers.keys() {
                allowed.insert(m);
            }
        }
    }
}
