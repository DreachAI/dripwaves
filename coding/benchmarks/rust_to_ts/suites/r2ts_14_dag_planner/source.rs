use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskSpec {
    pub id: String,
    pub duration: u64,
    pub deps: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskSchedule {
    pub earliest_start: u64,
    pub earliest_finish: u64,
    pub latest_start: u64,
    pub latest_finish: u64,
    pub slack: u64,
    pub is_critical: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DagPlan {
    pub topo_order: Vec<String>,
    pub layers: Vec<Vec<String>>,
    pub schedules: BTreeMap<String, TaskSchedule>,
    pub total_duration: u64,
    pub critical_path: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DagError {
    EmptyTaskId,
    DuplicateTask { id: String },
    MissingDependency { task_id: String, dep_id: String },
    DurationOverflow,
    CycleDetected { cycle: Vec<String> },
}

fn canonicalize_cycle(mut cycle: Vec<String>) -> Vec<String> {
    if cycle.is_empty() {
        return cycle;
    }
    let mut min_idx = 0usize;
    for i in 1..cycle.len() {
        if cycle[i] < cycle[min_idx] {
            min_idx = i;
        }
    }
    cycle.rotate_left(min_idx);
    cycle.push(cycle[0].clone());
    cycle
}

fn find_cycle(
    nodes: &[String],
    adj: &BTreeMap<String, Vec<String>>,
) -> Option<Vec<String>> {
    // 0 = unvisited, 1 = visiting, 2 = visited
    let mut color: BTreeMap<&str, u8> = BTreeMap::new();
    let mut stack: Vec<String> = Vec::new();

    fn dfs<'a>(
        u: &'a str,
        adj: &'a BTreeMap<String, Vec<String>>,
        color: &mut BTreeMap<&'a str, u8>,
        stack: &mut Vec<String>,
    ) -> Option<Vec<String>> {
        color.insert(u, 1);
        stack.push(u.to_string());
        if let Some(neighbors) = adj.get(u) {
            for v in neighbors {
                let c = *color.get(v.as_str()).unwrap_or(&0);
                if c == 1 {
                    let start = stack.iter().position(|x| x == v).unwrap();
                    return Some(canonicalize_cycle(stack[start..].to_vec()));
                }
                if c == 0 {
                    if let Some(found) = dfs(v.as_str(), adj, color, stack) {
                        return Some(found);
                    }
                }
            }
        }
        stack.pop();
        color.insert(u, 2);
        None
    }

    for node in nodes {
        if *color.get(node.as_str()).unwrap_or(&0) == 0 {
            if let Some(cycle) = dfs(node.as_str(), adj, &mut color, &mut stack) {
                return Some(cycle);
            }
        }
    }
    None
}

pub fn plan_dag(tasks: &[TaskSpec]) -> Result<DagPlan, DagError> {
    let mut durations: BTreeMap<String, u64> = BTreeMap::new();
    let mut deps_map: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for t in tasks {
        if t.id.is_empty() {
            return Err(DagError::EmptyTaskId);
        }
        if durations.contains_key(&t.id) {
            return Err(DagError::DuplicateTask { id: t.id.clone() });
        }
        durations.insert(t.id.clone(), t.duration);
        let dedup: BTreeSet<String> = t.deps.iter().cloned().collect();
        deps_map.insert(t.id.clone(), dedup.into_iter().collect());
    }

    let nodes: Vec<String> = durations.keys().cloned().collect();
    let mut adj: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();
    for id in &nodes {
        adj.insert(id.clone(), Vec::new());
        in_degree.insert(id.clone(), 0);
    }

    for (task_id, deps) in &deps_map {
        for dep_id in deps {
            if !durations.contains_key(dep_id) {
                return Err(DagError::MissingDependency {
                    task_id: task_id.clone(),
                    dep_id: dep_id.clone(),
                });
            }
            adj.get_mut(dep_id).unwrap().push(task_id.clone());
            *in_degree.get_mut(task_id).unwrap() += 1;
        }
    }
    for neighbors in adj.values_mut() {
        neighbors.sort();
    }

    if let Some(cycle) = find_cycle(&nodes, &adj) {
        return Err(DagError::CycleDetected { cycle });
    }

    if nodes.is_empty() {
        return Ok(DagPlan {
            topo_order: Vec::new(),
            layers: Vec::new(),
            schedules: BTreeMap::new(),
            total_duration: 0,
            critical_path: Vec::new(),
        });
    }

    // Kahn's topological sort with lexicographic min-heap tie breaking.
    let mut heap: BinaryHeap<Reverse<String>> = BinaryHeap::new();
    for (id, &deg) in &in_degree {
        if deg == 0 {
            heap.push(Reverse(id.clone()));
        }
    }
    let mut topo_order = Vec::with_capacity(nodes.len());
    let mut rem_deg = in_degree;
    while let Some(Reverse(u)) = heap.pop() {
        topo_order.push(u.clone());
        for v in &adj[&u] {
            let d = rem_deg.get_mut(v).unwrap();
            *d -= 1;
            if *d == 0 {
                heap.push(Reverse(v.clone()));
            }
        }
    }

    // Parallel layers: layer[u] = 0 if no deps, else 1 + max(layer[dep]).
    let mut layer_of: BTreeMap<String, usize> = BTreeMap::new();
    let mut max_layer = 0usize;
    for u in &topo_order {
        let mut l = 0usize;
        for dep in &deps_map[u] {
            l = l.max(layer_of[dep] + 1);
        }
        layer_of.insert(u.clone(), l);
        max_layer = max_layer.max(l);
    }
    let mut layers: Vec<Vec<String>> = vec![Vec::new(); max_layer + 1];
    for (id, &l) in &layer_of {
        layers[l].push(id.clone()); // BTreeMap iteration is already sorted!
    }

    // Forward pass (earliest start / finish)
    let mut es: BTreeMap<String, u64> = BTreeMap::new();
    let mut ef: BTreeMap<String, u64> = BTreeMap::new();
    let mut total_duration = 0u64;
    for u in &topo_order {
        let mut start = 0u64;
        for dep in &deps_map[u] {
            start = start.max(ef[dep]);
        }
        let finish = start
            .checked_add(durations[u])
            .ok_or(DagError::DurationOverflow)?;
        es.insert(u.clone(), start);
        ef.insert(u.clone(), finish);
        total_duration = total_duration.max(finish);
    }

    // Backward pass (latest start / finish)
    let mut ls: BTreeMap<String, u64> = BTreeMap::new();
    let mut lf: BTreeMap<String, u64> = BTreeMap::new();
    for u in topo_order.iter().rev() {
        let succs = &adj[u];
        let latest_finish = if succs.is_empty() {
            total_duration
        } else {
            succs.iter().map(|v| ls[v]).min().unwrap()
        };
        let latest_start = latest_finish - durations[u];
        lf.insert(u.clone(), latest_finish);
        ls.insert(u.clone(), latest_start);
    }

    let mut schedules = BTreeMap::new();
    for id in &nodes {
        let slack = ls[id] - es[id];
        schedules.insert(
            id.clone(),
            TaskSchedule {
                earliest_start: es[id],
                earliest_finish: ef[id],
                latest_start: ls[id],
                latest_finish: lf[id],
                slack,
                is_critical: slack == 0,
            },
        );
    }

    // Deterministic lexicographically smallest critical path along tight edges.
    let mut has_tight_in: BTreeSet<String> = BTreeSet::new();
    for u in &nodes {
        if !schedules[u].is_critical {
            continue;
        }
        for v in &adj[u] {
            if schedules[v].is_critical && ef[u] == es[v] {
                has_tight_in.insert(v.clone());
            }
        }
    }

    let mut critical_path = Vec::new();
    if let Some(mut cur) = nodes
        .iter()
        .find(|id| schedules[*id].is_critical && es[*id] == 0 && !has_tight_in.contains(*id))
        .cloned()
    {
        critical_path.push(cur.clone());
        while let Some(next) = adj[&cur]
            .iter()
            .find(|v| schedules[*v].is_critical && ef[&cur] == es[*v])
            .cloned()
        {
            critical_path.push(next.clone());
            cur = next;
        }
    }

    Ok(DagPlan {
        topo_order,
        layers,
        schedules,
        total_duration,
        critical_path,
    })
}
