export const GRAPH_DEFAULTS = Object.freeze({
    nodeSize: 5,
    lineWidth: 1,
    distance: 280,
    attraction: 0.022,
    repulsion: 100,
    minWeight: 0.25,
    minConfidence: 0,
    arrows: false,
    labels: true,
    labelThreshold: 0.6,
    hideIsolated: false,
    minimap: true,
    localDepth: 1,
    hiddenBooks: [],
    hiddenCategories: [],
    dragMode: 'all',
    dragStrength: 1.25,
    dragDamping: 0.82,
    dragSpeed: 1,
    dragSettleThreshold: 0.08,
    dragRepel: true,
    dragContinueAfterDrop: true,
});

export const GRAPH_PRESETS = Object.freeze({
    Compact: { distance: 120, repulsion: 16, attraction: 0.02 },
    Balanced: { distance: 280, repulsion: 100, attraction: 0.022 },
    Expanded: { distance: 720, repulsion: 160, attraction: 0.007 },
});

export function graphNeighbourhood(nodes, edges, roots, depth = 1) {
    const ids = new Set(nodes.map((node) => node.id)),
        result = new Set([...roots].filter((id) => ids.has(id)));
    if (!result.size) return result;
    const adjacency = new Map();
    for (const { source, target } of edges) {
        if (!adjacency.has(source)) adjacency.set(source, []);
        if (!adjacency.has(target)) adjacency.set(target, []);
        adjacency.get(source).push(target);
        adjacency.get(target).push(source);
    }
    let frontier = [...result];
    for (let step = 0; step < depth; step++) {
        const next = [];
        for (const id of frontier)
            for (const other of adjacency.get(id) || [])
                if (ids.has(other) && !result.has(other)) {
                    result.add(other);
                    next.push(other);
                }
        frontier = next;
        if (!frontier.length) break;
    }
    return result;
}

export function graphBounds(nodes, positions) {
    let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity,
        count = 0;
    for (let i = 0; i < nodes.length; i++) {
        const p = positions.get(nodes[i].id);
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        count++;
    }
    if (!count) return { x: 0, y: 0, width: 100, height: 100, minX: -50, minY: -50 };
    return {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        width: Math.max(40, maxX - minX),
        height: Math.max(40, maxY - minY),
        minX,
        minY,
    };
}

const _stepCells = new Map();
const _stepCellPool = [];
let _stepCellList = [];
let _stepPosArr = [];
let _stepMovable = new Uint8Array(0);
let _stepCellGX = new Int32Array(0);
let _stepCellGY = new Int32Array(0);
let _stepDegree = new Int32Array(0);
const _stepIdToIdx = new Map();

function _ensureStepBuffers(n) {
    if (_stepMovable.length < n) {
        const cap = Math.max(n, _stepMovable.length * 2, 64);
        _stepMovable = new Uint8Array(cap);
        _stepCellGX = new Int32Array(cap);
        _stepCellGY = new Int32Array(cap);
        _stepDegree = new Int32Array(cap);
    }
}

export function stepGraphLayout(nodes, edges, positions, options = {}, fixedId, activeIds = null, alpha = 1) {
    const n = nodes.length;
    if (!n) return 0;
    const distance = options.distance ?? 280,
        repulsion = options.repulsion ?? 100,
        attraction = options.attraction ?? 0.022,
        simAlpha = Math.max(0.001, Math.min(1, alpha ?? 1)),
        baseStrength = options.dragStrength ?? 1.25,
        strength = baseStrength * simAlpha,
        damping = Math.max(0.3, Math.min(0.97, options.dragDamping ?? 0.82)),
        speedScale = Math.max(0.1, options.dragSpeed ?? 1),
        doRepel = options.dragRepel !== false;

    _ensureStepBuffers(n);
    _stepPosArr.length = n;
    _stepIdToIdx.clear();

    let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
    for (let i = 0; i < n; i++) {
        const id = nodes[i].id;
        _stepIdToIdx.set(id, i);
        _stepDegree[i] = 0;
        const p = positions.get(id);
        _stepPosArr[i] = p || null;
        _stepMovable[i] = id !== fixedId && (!activeIds || activeIds.has(id)) ? 1 : 0;
        if (!p) continue;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }

    const eLen = edges.length;
    for (let i = 0; i < eLen; i++) {
        const u = _stepIdToIdx.get(edges[i].source);
        const v = _stepIdToIdx.get(edges[i].target);
        if (u !== undefined) _stepDegree[u]++;
        if (v !== undefined) _stepDegree[v]++;
    }

    if (doRepel && minX <= maxX) {
        const cellSize = Math.max(96, Math.min(360, distance * 0.95));
        const invCell = 1 / cellSize;
        const maxRepel = distance * 0.28 * strength;
        const repConst = repulsion * 500 * strength;
        const maxRepelRange = Math.max(distance * 3.5, 700);
        const maxRepelRangeSq = maxRepelRange * maxRepelRange;
        const invMaxRange = 1 / maxRepelRange;
        const isoRange = Math.min(maxRepelRange, distance * 1.15);
        const isoRangeSq = isoRange * isoRange;
        const invIsoRange = 1 / isoRange;
        const minSep = Math.max(22, (options.nodeSize ?? 5) * 3.2 + 12);
        const minSepStrength = baseStrength * Math.max(0.25, simAlpha);

        _stepCells.clear();
        let usedCells = 0;
        for (let i = 0; i < n; i++) {
            const p = _stepPosArr[i];
            if (!p) continue;
            const gx = Math.floor(p.x * invCell);
            const gy = Math.floor(p.y * invCell);
            _stepCellGX[i] = gx;
            _stepCellGY[i] = gy;
            const key = (gx + 1048576) * 2097152 + (gy + 1048576);
            let c = _stepCells.get(key);
            if (!c) {
                if (usedCells < _stepCellPool.length) {
                    c = _stepCellPool[usedCells];
                    c.x = 0;
                    c.y = 0;
                    c.gx = gx;
                    c.gy = gy;
                    c.items.length = 0;
                } else {
                    c = { x: 0, y: 0, gx, gy, items: [] };
                    _stepCellPool.push(c);
                }
                usedCells++;
                _stepCells.set(key, c);
            }
            c.x += p.x;
            c.y += p.y;
            c.items.push(i);
        }

        _stepCellList.length = usedCells;
        for (let ci = 0; ci < usedCells; ci++) {
            const c = _stepCellPool[ci];
            const invLen = 1 / c.items.length;
            c.x *= invLen;
            c.y *= invLen;
            _stepCellList[ci] = c;
        }

        const cellCullLimit = maxRepelRange + cellSize;
        for (let i = 0; i < n; i++) {
            if (!_stepMovable[i]) continue;
            const p = _stepPosArr[i];
            if (!p) continue;
            const isIso = _stepDegree[i] === 0;
            const nodeRangeSq = isIso ? isoRangeSq : maxRepelRangeSq;
            const nodeInvRange = isIso ? invIsoRange : invMaxRange;
            const px = p.x,
                py = p.y,
                myGX = _stepCellGX[i],
                myGY = _stepCellGY[i];
            let fx = 0,
                fy = 0;

            for (let ci = 0; ci < usedCells; ci++) {
                const c = _stepCellList[ci];
                const dgx = c.gx - myGX;
                const dgy = c.gy - myGY;
                const inLocal3x3 = dgx >= -1 && dgx <= 1 && dgy >= -1 && dgy <= 1;

                if (inLocal3x3) {
                    const items = c.items;
                    const len = items.length;
                    const stride = len > 80 ? Math.ceil(len / 80) : 1;
                    for (let j = stride > 1 ? i % stride : 0; j < len; j += stride) {
                        const idx = items[j];
                        if (idx === i) continue;
                        const q = _stepPosArr[idx];
                        let dx = px - q.x,
                            dy = py - q.y;
                        let d2 = dx * dx + dy * dy;
                        if (d2 >= nodeRangeSq) continue;
                        if (d2 < 1e-4) {
                            const angle = ((i * 29 + idx * 17 + 1) * 2.399963) % 6.283185307179586;
                            dx = Math.cos(angle) * 0.5;
                            dy = Math.sin(angle) * 0.5;
                            d2 = 0.25;
                        }
                        const rawD = Math.sqrt(d2);
                        const d = rawD > 12 ? rawD : 12;
                        const taper = 1 - rawD * nodeInvRange;
                        let force = (repConst / (d * d)) * taper * stride;
                        if (rawD < minSep) force += (minSep - rawD) * 0.22 * minSepStrength;
                        if (force > maxRepel) force = maxRepel;
                        const invD = 1 / rawD;
                        fx += dx * invD * force;
                        fy += dy * invD * force;
                    }
                } else if (!isIso) {
                    const dcx = px - c.x;
                    const dcy = py - c.y;
                    if (dcx > cellCullLimit || dcx < -cellCullLimit || dcy > cellCullLimit || dcy < -cellCullLimit)
                        continue;
                    const d2 = dcx * dcx + dcy * dcy;
                    if (d2 >= maxRepelRangeSq || d2 < 1e-4) continue;
                    const rawD = Math.sqrt(d2);
                    const d = rawD > cellSize * 0.5 ? rawD : cellSize * 0.5;
                    const taper = 1 - rawD * invMaxRange;
                    let force = ((repConst * c.items.length) / (d * d)) * taper;
                    if (force > maxRepel) force = maxRepel;
                    const invD = 1 / rawD;
                    fx += dcx * invD * force;
                    fy += dcy * invD * force;
                }
            }
            p.vx += fx;
            p.vy += fy;
        }
    }

    const attrStrength = attraction * strength;
    const maxSpring = distance * 0.35 * strength;
    for (let i = 0; i < eLen; i++) {
        const edge = edges[i];
        const u = _stepIdToIdx.get(edge.source);
        const v = _stepIdToIdx.get(edge.target);
        if (u === undefined || v === undefined) continue;
        const sMov = _stepMovable[u];
        const tMov = _stepMovable[v];
        if (!sMov && !tMov) continue;
        const p = _stepPosArr[u],
            q = _stepPosArr[v];
        if (!p || !q) continue;
        const dx = q.x - p.x,
            dy = q.y - p.y,
            d2 = dx * dx + dy * dy,
            d = d2 > 1 ? Math.sqrt(d2) : 1;
        const maxDeg = _stepDegree[u] > _stepDegree[v] ? _stepDegree[u] : _stepDegree[v];
        const hubScale = maxDeg > 4 ? Math.pow(4 / maxDeg, 0.38) : 1;
        let f = (d - distance) * attrStrength * (edge.weight ?? 0.5) * hubScale;
        if (f > maxSpring) f = maxSpring;
        else if (f < -maxSpring) f = -maxSpring;
        const fx = (dx / d) * f,
            fy = (dy / d) * f;
        if (sMov) {
            p.vx += fx;
            p.vy += fy;
        }
        if (tMov) {
            q.vx -= fx;
            q.vy -= fy;
        }
    }

    const cap = Math.max(4, Math.min(200, distance * 0.125 * speedScale));
    const negCap = -cap;
    let maxMove = 0;
    for (let i = 0; i < n; i++) {
        const p = _stepPosArr[i];
        if (!p) continue;
        if (!_stepMovable[i]) {
            p.vx = 0;
            p.vy = 0;
            continue;
        }
        const vx = p.vx * damping;
        const vy = p.vy * damping;
        p.vx = vx;
        p.vy = vy;
        const dx = vx > cap ? cap : vx < negCap ? negCap : vx;
        const dy = vy > cap ? cap : vy < negCap ? negCap : vy;
        p.x += dx;
        p.y += dy;
        const move = (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy);
        if (move > maxMove) maxMove = move;
    }
    return maxMove;
}

function resolveOverlaps(componentNodes, posMap, minSep, passes = 8) {
    if (componentNodes.length < 2 || minSep <= 0) return;
    const cellSize = Math.max(minSep, 24);
    const minSepSq = minSep * minSep;
    for (let pass = 0; pass < passes; pass++) {
        const grid = new Map();
        for (let i = 0; i < componentNodes.length; i++) {
            const id = componentNodes[i].id;
            const p = posMap.get(id);
            const gx = Math.floor(p.x / cellSize);
            const gy = Math.floor(p.y / cellSize);
            const key = gx + ',' + gy;
            let bucket = grid.get(key);
            if (!bucket) {
                bucket = [];
                grid.set(key, bucket);
            }
            bucket.push(i);
        }
        let moved = false;
        for (let i = 0; i < componentNodes.length; i++) {
            const p = posMap.get(componentNodes[i].id);
            const gx = Math.floor(p.x / cellSize);
            const gy = Math.floor(p.y / cellSize);
            for (let ox = -1; ox <= 1; ox++) {
                for (let oy = -1; oy <= 1; oy++) {
                    const bucket = grid.get(gx + ox + ',' + (gy + oy));
                    if (!bucket) continue;
                    for (let bi = 0; bi < bucket.length; bi++) {
                        const j = bucket[bi];
                        if (j <= i) continue;
                        const q = posMap.get(componentNodes[j].id);
                        let dx = q.x - p.x;
                        let dy = q.y - p.y;
                        let d2 = dx * dx + dy * dy;
                        if (d2 >= minSepSq) continue;
                        let d = Math.sqrt(d2);
                        if (d < 1e-4) {
                            const angle = ((i * 31 + j * 17) * 2.399963) % (Math.PI * 2);
                            dx = Math.cos(angle);
                            dy = Math.sin(angle);
                            d = 1;
                        }
                        const push = (minSep - d) * 0.52;
                        const nx = (dx / d) * push;
                        const ny = (dy / d) * push;
                        p.x -= nx;
                        p.y -= ny;
                        q.x += nx;
                        q.y += ny;
                        moved = true;
                    }
                }
            }
        }
        if (!moved) break;
    }
}

function layoutConnectedComponent(compNodes, compEdges, posMap, options) {
    const n = compNodes.length;
    const distance = Math.max(45, options.distance ?? 220);
    const nodeSize = Math.max(3, options.nodeSize ?? 5);
    const minSep = Math.max(32, nodeSize * 3.4 + 20, Math.min(distance * 0.35, 72));

    if (n === 1) {
        posMap.set(compNodes[0].id, { x: 0, y: 0, vx: 0, vy: 0 });
        return;
    }
    if (n === 2) {
        const half = Math.max(minSep * 0.65, distance * 0.5);
        posMap.set(compNodes[0].id, { x: -half, y: 0, vx: 0, vy: 0 });
        posMap.set(compNodes[1].id, { x: half, y: 0, vx: 0, vy: 0 });
        return;
    }

    const adj = new Map(compNodes.map((node) => [node.id, []]));
    for (let i = 0; i < compEdges.length; i++) {
        const e = compEdges[i];
        adj.get(e.source)?.push(e.target);
        adj.get(e.target)?.push(e.source);
    }

    let rootId = compNodes[0].id;
    let bestDeg = -1;
    for (const node of compNodes) {
        const deg = adj.get(node.id).length;
        if (deg > bestDeg || (deg === bestDeg && node.id < rootId)) {
            bestDeg = deg;
            rootId = node.id;
        }
    }

    const layers = [];
    const visited = new Set([rootId]);
    let frontier = [rootId];
    while (frontier.length) {
        layers.push(frontier);
        const next = [];
        for (const u of frontier) {
            const neighbors = adj.get(u).slice().sort();
            for (const v of neighbors) {
                if (!visited.has(v)) {
                    visited.add(v);
                    next.push(v);
                }
            }
        }
        frontier = next;
    }
    for (const node of compNodes) {
        if (!visited.has(node.id)) {
            visited.add(node.id);
            if (!layers.length) layers.push([]);
            layers[layers.length - 1].push(node.id);
        }
    }

    const baseRingStep = Math.max(minSep * 1.4, distance * 0.72);
    let prevRadius = 0;
    for (let li = 0; li < layers.length; li++) {
        const ring = layers[li];
        if (li === 0) {
            posMap.set(ring[0], { x: 0, y: 0, vx: 0, vy: 0 });
            continue;
        }
        const minCircR = (ring.length * Math.max(minSep * 1.25, distance * 0.28)) / (Math.PI * 2);
        const radius = Math.max(prevRadius + baseRingStep, minCircR);
        prevRadius = radius;
        const step = (Math.PI * 2) / ring.length;
        const phase = li * 0.37;
        for (let idx = 0; idx < ring.length; idx++) {
            const angle = phase + idx * step;
            posMap.set(ring[idx], {
                x: Math.cos(angle) * radius,
                y: Math.sin(angle) * radius,
                vx: 0,
                vy: 0,
            });
        }
    }

    const settleSteps = n > 250 ? 60 : n > 100 ? 85 : 100;
    const settleOpts = { ...options, dragStrength: 1, dragDamping: 0.78, dragSpeed: 1.2, dragRepel: true };
    for (let s = 0; s < settleSteps; s++) {
        const stepAlpha = Math.max(0.25, 1 - (s / settleSteps) * 0.72);
        const move = stepGraphLayout(compNodes, compEdges, posMap, settleOpts, undefined, null, stepAlpha);
        if (move < 0.08) break;
    }

    resolveOverlaps(compNodes, posMap, minSep, 10);

    const b = graphBounds(compNodes, posMap);
    for (let i = 0; i < n; i++) {
        const p = posMap.get(compNodes[i].id);
        p.x -= b.x;
        p.y -= b.y;
        p.vx = 0;
        p.vy = 0;
    }
}

export function computeStaticGraphLayout(nodes, edges, positions, options = {}, { preserveExisting = false } = {}) {
    if (!nodes.length) return positions;
    const distance = Math.max(45, options.distance ?? 220);
    const nodeSize = Math.max(3, options.nodeSize ?? 5);
    const minSep = Math.max(32, nodeSize * 3.4 + 20, Math.min(distance * 0.35, 72));

    if (preserveExisting) {
        const missing = nodes.filter((n) => !positions.has(n.id));
        if (!missing.length) return positions;
        const existing = nodes.filter((n) => positions.has(n.id));
        const b = existing.length ? graphBounds(existing, positions) : { x: 0, y: 0, width: 0, height: 0 };
        const baseRadius = Math.max(distance * 0.8, Math.hypot(b.width, b.height) * 0.52 + minSep * 1.5);
        for (let i = 0; i < missing.length; i++) {
            const angle = i * 2.399963;
            const r = baseRadius + minSep * 0.85 * Math.sqrt(i + 1);
            positions.set(missing[i].id, {
                x: b.x + Math.cos(angle) * r,
                y: b.y + Math.sin(angle) * r,
                vx: 0,
                vy: 0,
            });
        }
        return positions;
    }

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const adj = new Map(nodes.map((n) => [n.id, []]));
    const validEdges = [];
    for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (!nodeMap.has(e.source) || !nodeMap.has(e.target) || e.source === e.target) continue;
        adj.get(e.source).push(e.target);
        adj.get(e.target).push(e.source);
        validEdges.push(e);
    }

    const visited = new Set();
    const components = [];
    const isolated = [];
    const sortedNodes = nodes.slice().sort((a, b) => a.id.localeCompare(b.id));

    for (const node of sortedNodes) {
        if (visited.has(node.id)) continue;
        if (adj.get(node.id).length === 0) {
            visited.add(node.id);
            isolated.push(node);
            continue;
        }
        const compNodes = [];
        const queue = [node.id];
        visited.add(node.id);
        for (let qi = 0; qi < queue.length; qi++) {
            const id = queue[qi];
            compNodes.push(nodeMap.get(id));
            const neighbors = adj.get(id);
            for (let ni = 0; ni < neighbors.length; ni++) {
                const nb = neighbors[ni];
                if (!visited.has(nb)) {
                    visited.add(nb);
                    queue.push(nb);
                }
            }
        }
        const compIds = new Set(compNodes.map((item) => item.id));
        const compEdges = validEdges.filter((e) => compIds.has(e.source) && compIds.has(e.target));
        components.push({ nodes: compNodes, edges: compEdges });
    }

    components.sort((a, b) => b.nodes.length - a.nodes.length || a.nodes[0].id.localeCompare(b.nodes[0].id));

    const compGap = Math.max(95, distance * 0.72);
    const placedBoxes = [];

    const overlapsAny = (x, y, w, h) => {
        const halfW = w / 2 + compGap;
        const halfH = h / 2 + compGap;
        for (let i = 0; i < placedBoxes.length; i++) {
            const box = placedBoxes[i];
            if (Math.abs(x - box.cx) < halfW + box.w / 2 && Math.abs(y - box.cy) < halfH + box.h / 2) {
                return true;
            }
        }
        return false;
    };

    for (let ci = 0; ci < components.length; ci++) {
        const comp = components[ci];
        const localPos = new Map();
        layoutConnectedComponent(comp.nodes, comp.edges, localPos, options);
        const b = graphBounds(comp.nodes, localPos);
        const w = Math.max(minSep, b.width);
        const h = Math.max(minSep, b.height);

        let cx = 0,
            cy = 0;
        if (placedBoxes.length > 0) {
            let maxSpan = 0;
            let maxRight = -Infinity;
            for (let bi = 0; bi < placedBoxes.length; bi++) {
                const box = placedBoxes[bi];
                const reach = Math.hypot(box.cx, box.cy) + Math.max(box.w, box.h) * 0.5;
                if (reach > maxSpan) maxSpan = reach;
                const rightEdge = box.cx + box.w * 0.5;
                if (rightEdge > maxRight) maxRight = rightEdge;
            }
            const selfHalf = Math.min(w, h) * 0.5;
            const startRadius = Math.max(compGap, selfHalf + compGap);
            const radialStep = Math.max(40, compGap * 0.45, Math.min(w, h) * 0.18);
            const maxRadius = maxSpan + Math.max(w, h) + compGap * 4;
            let found = false;
            for (let radius = startRadius; radius <= maxRadius && !found; radius += radialStep) {
                const steps = Math.max(
                    16,
                    Math.min(64, Math.ceil((Math.PI * 2 * radius) / Math.max(compGap * 0.8, radialStep))),
                );
                for (let s = 0; s < steps; s++) {
                    const angle = (s / steps) * Math.PI * 2 + ci * 0.618;
                    const tx = Math.cos(angle) * radius;
                    const ty = Math.sin(angle) * radius;
                    if (!overlapsAny(tx, ty, w, h)) {
                        cx = tx;
                        cy = ty;
                        found = true;
                        break;
                    }
                }
            }
            if (!found) {
                cx = maxRight + compGap + w * 0.5;
                cy = 0;
            }
        }
        placedBoxes.push({ cx, cy, w, h });
        for (const node of comp.nodes) {
            const p = localPos.get(node.id);
            const prev = positions.get(node.id);
            positions.set(node.id, {
                x: p.x + cx,
                y: p.y + cy,
                vx: 0,
                vy: 0,
                alpha: prev?.alpha ?? 1,
                labelAlpha: prev?.labelAlpha ?? 0,
            });
        }
    }

    if (isolated.length) {
        isolated.sort(
            (a, b) =>
                (a.category || '').localeCompare(b.category || '') ||
                (a.name || '').localeCompare(b.name || '') ||
                a.id.localeCompare(b.id),
        );
        const connectedNodes = components.flatMap((c) => c.nodes);
        const spacing = Math.max(minSep * 1.35, Math.min(distance * 0.5, 95));
        if (!connectedNodes.length) {
            const cols = Math.ceil(Math.sqrt(isolated.length * 1.35));
            const rows = Math.ceil(isolated.length / cols);
            for (let i = 0; i < isolated.length; i++) {
                const col = i % cols;
                const row = Math.floor(i / cols);
                const prev = positions.get(isolated[i].id);
                positions.set(isolated[i].id, {
                    x: (col - (cols - 1) / 2) * spacing,
                    y: (row - (rows - 1) / 2) * spacing,
                    vx: 0,
                    vy: 0,
                    alpha: prev?.alpha ?? 1,
                    labelAlpha: prev?.labelAlpha ?? 0,
                });
            }
        } else {
            const b = graphBounds(connectedNodes, positions);
            let ringRadius = Math.max(Math.hypot(b.width, b.height) * 0.52 + compGap * 0.9, spacing * 2);
            let placed = 0;
            while (placed < isolated.length) {
                const capacity = Math.max(8, Math.floor((Math.PI * 2 * ringRadius) / spacing));
                const count = Math.min(capacity, isolated.length - placed);
                const angleStep = (Math.PI * 2) / count;
                for (let k = 0; k < count; k++) {
                    const node = isolated[placed + k];
                    const angle = -Math.PI / 2 + k * angleStep;
                    const prev = positions.get(node.id);
                    positions.set(node.id, {
                        x: b.x + Math.cos(angle) * ringRadius,
                        y: b.y + Math.sin(angle) * ringRadius,
                        vx: 0,
                        vy: 0,
                        alpha: prev?.alpha ?? 1,
                        labelAlpha: prev?.labelAlpha ?? 0,
                    });
                }
                placed += count;
                ringRadius += spacing * 1.1;
            }
        }
    }

    return positions;
}
