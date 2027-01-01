import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBundledResource } from './runtime.js';

export interface PySymbol {
  name: string;
  kind: 'class' | 'def';
  line: number;
}

export interface PyFileNode {
  lineCount: number;
  imports: string[];
  symbols: PySymbol[];
}

export interface PyDepGraph {
  totalPyFiles: number;
  files: Record<string, PyFileNode>;
}

export type GuideMode = 'top_down' | 'bottom_up';

export interface ComputedGuideItem {
  orderIndex: number;
  filePath: string;
  layer: number;
  inDegree: number;
  outDegree: number;
  lineCount: number;
  symbols: PySymbol[];
  importedBySample: string[];
  importsSample: string[];
  reason: string;
}

export interface ComputedGuideResult {
  stats: {
    totalPyFiles: number;
    scopedFiles: number;
    edgeCount: number;
  };
  suggestedEntries: string[];
  items: ComputedGuideItem[];
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function getPyDepScriptPath(): string {
  return (
    resolveBundledResource(['scripts/py_dep_graph.py'], SCRIPT_DIR) ??
    path.resolve(SCRIPT_DIR, '../scripts/py_dep_graph.py')
  );
}

const UTILITY_HINT_RE =
  /(^|\/)(logger|exceptions|envs|version|typing|types|constants|logging_utils)\b/i;

const ENTRY_HINT_RE = /(entrypoints\/|cli\/|llm\.py$|core\.py$|server\.py$|main\.py$)/i;

function pythonCandidates(rootPath: string): Array<{ bin: string; extraArgs: string[] }> {
  const out: Array<{ bin: string; extraArgs: string[] }> = [];
  if (process.env.PYTHON_BIN?.trim()) {
    out.push({ bin: process.env.PYTHON_BIN.trim(), extraArgs: [] });
  }
  const venvBins =
    process.platform === 'win32'
      ? [
          path.join(rootPath, '.venv', 'Scripts', 'python.exe'),
          path.join(rootPath, 'venv', 'Scripts', 'python.exe'),
        ]
      : [
          path.join(rootPath, '.venv', 'bin', 'python'),
          path.join(rootPath, 'venv', 'bin', 'python'),
        ];
  for (const vb of venvBins) {
    if (fs.existsSync(vb)) out.push({ bin: vb, extraArgs: [] });
  }
  if (process.platform === 'win32') {
    out.push({ bin: 'python', extraArgs: [] });
    out.push({ bin: 'py', extraArgs: ['-3'] });
    out.push({ bin: 'python3', extraArgs: [] });
  } else {
    out.push({ bin: 'python3', extraArgs: [] });
    out.push({ bin: 'python', extraArgs: [] });
  }
  return out;
}

export function extractPyDepGraph(
  rootPath: string,
  includeTests = false
): Promise<PyDepGraph> {
  const candidates = pythonCandidates(rootPath);
  const scriptPath = getPyDepScriptPath();

  const trySpawn = (idx: number): Promise<PyDepGraph> =>
    new Promise((resolve, reject) => {
      const cand = candidates[idx];
      const child = spawn(cand.bin, [...cand.extraArgs, scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const chunks: Buffer[] = [];
      let stderr = '';
      let settled = false;
      const failOrRetry = (err: Error, allowRetry: boolean) => {
        if (settled) return;
        settled = true;
        if (allowRetry && idx + 1 < candidates.length) {
          resolve(trySpawn(idx + 1));
        } else {
          reject(err);
        }
      };

      child.stdout.on('data', (d: Buffer) => chunks.push(d));
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString('utf8');
      });
      child.on('error', (err) => failOrRetry(err, true));
      child.on('close', (code) => {
        if (settled) return;
        if (code !== 0) {
          // On Windows, Microsoft Store alias `python3` exits 9009 / reports Microsoft Store stub
          const isWinStub =
            process.platform === 'win32' &&
            (code === 9009 || stderr.includes('Microsoft Store'));
          failOrRetry(
            new Error(stderr.trim() || `py_dep_graph exited with ${code}`),
            isWinStub
          );
          return;
        }
        settled = true;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as PyDepGraph;
          resolve(parsed);
        } catch (err) {
          reject(err);
        }
      });

      child.stdin.write(JSON.stringify({ rootPath, includeTests }));
      child.stdin.end();
    });

  return trySpawn(0);
}

function tarjanScc(nodes: string[], adj: Map<string, Set<string>>): string[][] {
  let indexCounter = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sccs: string[][] = [];
  const nodeSet = new Set(nodes);

  function strongConnect(v: string) {
    indices.set(v, indexCounter);
    lowlink.set(v, indexCounter);
    indexCounter++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!nodeSet.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  }

  for (const n of nodes) {
    if (!indices.has(n)) strongConnect(n);
  }
  return sccs;
}

export function computeFileReadingOrder(
  graph: PyDepGraph,
  opts: {
    mode?: GuideMode;
    entryFile?: string;
    scopePrefix?: string;
    limit?: number;
  }
): ComputedGuideResult {
  const mode: GuideMode = opts.mode === 'bottom_up' ? 'bottom_up' : 'top_down';
  const entryFile = (opts.entryFile || '').trim().replace(/^\.\//, '');
  const scopePrefix = (opts.scopePrefix || '').trim().replace(/^\.\//, '').replace(/\/+$/, '');
  const limit = Math.min(100, Math.max(5, opts.limit ?? 35));

  const allFiles = Object.keys(graph.files).sort();
  const adj = new Map<string, Set<string>>();
  const revAdj = new Map<string, Set<string>>();

  let edgeCount = 0;
  for (const f of allFiles) {
    const imps = new Set(graph.files[f].imports);
    adj.set(f, imps);
    edgeCount += imps.size;
    for (const t of imps) {
      let rev = revAdj.get(t);
      if (!rev) {
        rev = new Set();
        revAdj.set(t, rev);
      }
      rev.add(f);
    }
  }

  const scoped = scopePrefix
    ? allFiles.filter((f) => f === scopePrefix || f.startsWith(`${scopePrefix}/`))
    : allFiles;
  const scopedSet = new Set(scoped);

  const suggestedEntries = scoped
    .filter((f) => !f.endsWith('/__init__.py') && f !== '__init__.py')
    .sort((a, b) => {
      const ha = ENTRY_HINT_RE.test(a) ? 0 : 1;
      const hb = ENTRY_HINT_RE.test(b) ? 0 : 1;
      if (ha !== hb) return ha - hb;
      const ra = revAdj.get(a)?.size ?? 0;
      const rb = revAdj.get(b)?.size ?? 0;
      if (ra !== rb) return ra - rb;
      return (adj.get(b)?.size ?? 0) - (adj.get(a)?.size ?? 0) || a.localeCompare(b);
    })
    .slice(0, 15);

  let subNodes: string[];
  const layerMap = new Map<string, number>();

  if (entryFile && graph.files[entryFile]) {
    layerMap.set(entryFile, 0);
    const q: string[] = [entryFile];
    let head = 0;
    while (head < q.length && layerMap.size < Math.max(limit * 4, 220)) {
      const cur = q[head++];
      const d = layerMap.get(cur)!;
      const neighbors = [...(adj.get(cur) ?? [])].sort((a, b) => {
        const ua = UTILITY_HINT_RE.test(a) ? 1 : 0;
        const ub = UTILITY_HINT_RE.test(b) ? 1 : 0;
        if (ua !== ub) return ua - ub;
        const ia = a.endsWith('__init__.py') ? 1 : 0;
        const ib = b.endsWith('__init__.py') ? 1 : 0;
        if (ia !== ib) return ia - ib;
        return (adj.get(b)?.size ?? 0) - (adj.get(a)?.size ?? 0) || a.localeCompare(b);
      });
      for (const nxt of neighbors) {
        if (scopePrefix && !scopedSet.has(nxt)) continue;
        if (!layerMap.has(nxt)) {
          layerMap.set(nxt, d + 1);
          q.push(nxt);
        }
      }
    }
    subNodes = [...layerMap.keys()];
  } else {
    subNodes = scoped.filter((f) => !f.endsWith('__init__.py'));
    if (subNodes.length === 0) subNodes = scoped;
  }

  let filteredNodes = subNodes.filter(
    (f) => f === entryFile || !f.endsWith('__init__.py')
  );
  if (filteredNodes.length === 0) filteredNodes = subNodes;
  const subSet = new Set(filteredNodes);

  const countInSub = (set: Set<string> | undefined) => {
    if (!set) return 0;
    let c = 0;
    for (const x of set) if (subSet.has(x)) c++;
    return c;
  };

  let ordered: Array<{ file: string; layer: number }>;

  if (mode === 'bottom_up') {
    const sccs = tarjanScc(filteredNodes, adj);
    const nodeToScc = new Map<string, number>();
    sccs.forEach((comp, idx) => {
      for (const n of comp) nodeToScc.set(n, idx);
    });

    const sccDeps = new Map<number, Set<number>>();
    for (const u of filteredNodes) {
      const su = nodeToScc.get(u)!;
      for (const v of adj.get(u) ?? []) {
        if (!subSet.has(v)) continue;
        const sv = nodeToScc.get(v)!;
        if (su !== sv) {
          let set = sccDeps.get(su);
          if (!set) {
            set = new Set();
            sccDeps.set(su, set);
          }
          set.add(sv);
        }
      }
    }

    const sccLayer = new Map<number, number>();
    const getLayer = (sid: number): number => {
      if (sccLayer.has(sid)) return sccLayer.get(sid)!;
      const deps = sccDeps.get(sid);
      let val = 0;
      if (deps && deps.size > 0) {
        val = 1 + Math.max(...[...deps].map(getLayer));
      }
      sccLayer.set(sid, val);
      return val;
    };
    for (let sid = 0; sid < sccs.length; sid++) getLayer(sid);

    const ranked = [...filteredNodes].sort((a, b) => {
      const la = sccLayer.get(nodeToScc.get(a)!)!;
      const lb = sccLayer.get(nodeToScc.get(b)!)!;
      if (la !== lb) return la - lb;
      const ra = countInSub(revAdj.get(a));
      const rb = countInSub(revAdj.get(b));
      if (ra !== rb) return rb - ra;
      const ga = revAdj.get(a)?.size ?? 0;
      const gb = revAdj.get(b)?.size ?? 0;
      if (ga !== gb) return gb - ga;
      return graph.files[a].lineCount - graph.files[b].lineCount || a.localeCompare(b);
    });

    ordered = ranked.slice(0, limit).map((f) => ({
      file: f,
      layer: sccLayer.get(nodeToScc.get(f)!)!,
    }));
  } else {
    // top_down
    if (entryFile && subSet.has(entryFile)) {
      const ranked = [...filteredNodes].sort((a, b) => {
        const la = layerMap.get(a) ?? 999;
        const lb = layerMap.get(b) ?? 999;
        if (la !== lb) return la - lb;
        // Deprioritize boilerplate utility files in top-down reading
        const ua = UTILITY_HINT_RE.test(a) ? 1 : 0;
        const ub = UTILITY_HINT_RE.test(b) ? 1 : 0;
        if (ua !== ub) return ua - ub;
        // Prefer orchestrator modules with richer outgoing dependencies within subgraph
        const oa = countInSub(adj.get(a));
        const ob = countInSub(adj.get(b));
        if (oa !== ob) return ob - oa;
        const ra = countInSub(revAdj.get(a));
        const rb = countInSub(revAdj.get(b));
        if (ra !== rb) return rb - ra;
        return a.localeCompare(b);
      });
      ordered = ranked.slice(0, limit).map((f) => ({
        file: f,
        layer: layerMap.get(f) ?? 0,
      }));
    } else {
      const roots = [...filteredNodes].sort((a, b) => {
        const ua = UTILITY_HINT_RE.test(a) ? 1 : 0;
        const ub = UTILITY_HINT_RE.test(b) ? 1 : 0;
        if (ua !== ub) return ua - ub;
        const ra = countInSub(revAdj.get(a));
        const rb = countInSub(revAdj.get(b));
        if (ra !== rb) return ra - rb;
        return countInSub(adj.get(b)) - countInSub(adj.get(a)) || a.localeCompare(b);
      });

      const bfsLayer = new Map<string, number>();
      const q: string[] = [];
      for (const r of roots.slice(0, 3)) {
        bfsLayer.set(r, 0);
        q.push(r);
      }
      let head = 0;
      while (head < q.length) {
        const cur = q[head++];
        const d = bfsLayer.get(cur)!;
        const neighbors = [...(adj.get(cur) ?? [])]
          .filter((n) => subSet.has(n))
          .sort((a, b) => countInSub(adj.get(b)) - countInSub(adj.get(a)) || a.localeCompare(b));
        for (const nxt of neighbors) {
          if (!bfsLayer.has(nxt)) {
            bfsLayer.set(nxt, d + 1);
            q.push(nxt);
          }
        }
      }

      const ranked = [...filteredNodes].sort((a, b) => {
        const la = bfsLayer.get(a) ?? 999;
        const lb = bfsLayer.get(b) ?? 999;
        if (la !== lb) return la - lb;
        const ua = UTILITY_HINT_RE.test(a) ? 1 : 0;
        const ub = UTILITY_HINT_RE.test(b) ? 1 : 0;
        if (ua !== ub) return ua - ub;
        return countInSub(adj.get(b)) - countInSub(adj.get(a)) || a.localeCompare(b);
      });
      ordered = ranked.slice(0, limit).map((f) => ({
        file: f,
        layer: bfsLayer.get(f) ?? 99,
      }));
    }
  }

  const items: ComputedGuideItem[] = ordered.map(({ file, layer }, idx) => {
    const node = graph.files[file];
    const inDeg = revAdj.get(file)?.size ?? 0;
    const outDeg = adj.get(file)?.size ?? 0;
    const inSub = [...(revAdj.get(file) ?? [])].filter((x) => subSet.has(x)).sort();
    const outSub = [...(adj.get(file) ?? [])].filter((x) => subSet.has(x)).sort();
    const symPreview = node.symbols.slice(0, 4).map((s) => s.name).join(', ');

    let reason =
      mode === 'bottom_up'
        ? `自底向上第 ${layer} 层 · 被 ${inDeg} 个模块引用`
        : file === entryFile
        ? `起点入口 · 直接引入 ${outSub.length} 个子模块`
        : `自顶向下第 ${layer} 层 · 被 ${inDeg} 个模块引用`;
    if (symPreview) reason += ` · 核心符号: ${symPreview}`;

    return {
      orderIndex: idx + 1,
      filePath: file,
      layer,
      inDegree: inDeg,
      outDegree: outDeg,
      lineCount: node.lineCount,
      symbols: node.symbols,
      importedBySample: inSub.slice(0, 4),
      importsSample: outSub.slice(0, 6),
      reason,
    };
  });

  return {
    stats: {
      totalPyFiles: graph.totalPyFiles,
      scopedFiles: scoped.length,
      edgeCount,
    },
    suggestedEntries,
    items,
  };
}

export function buildTopicMapSummary(
  graph: PyDepGraph,
  topic: string,
  scopePrefix?: string
): { summaryText: string; stats: { totalPyFiles: number; scopedFiles: number; edgeCount: number } } {
  const prefix = (scopePrefix || '').trim().replace(/^\.\//, '').replace(/\/+$/, '');
  const allFiles = Object.keys(graph.files);
  const revCount = new Map<string, number>();
  let edgeCount = 0;

  for (const f of allFiles) {
    const imps = graph.files[f].imports;
    edgeCount += imps.length;
    for (const t of imps) {
      revCount.set(t, (revCount.get(t) ?? 0) + 1);
    }
  }

  const scoped = prefix
    ? allFiles.filter((f) => f === prefix || f.startsWith(`${prefix}/`))
    : allFiles;

  // Extract ASCII tokens (>=2 chars) and split snake/camel parts for matching
  const rawTokens = topic
    .toLowerCase()
    .match(/[a-z0-9_]{2,}/g) ?? [];
  const keywords = new Set<string>();
  for (const tok of rawTokens) {
    keywords.add(tok);
    for (const part of tok.split('_')) {
      if (part.length >= 2) keywords.add(part);
    }
  }

  const scored = scoped
    .filter((f) => !f.endsWith('__init__.py'))
    .map((f) => {
      const node = graph.files[f];
      const pathLower = f.toLowerCase();
      const symText = node.symbols.map((s) => s.name.toLowerCase()).join(' ');
      let kwScore = 0;
      for (const kw of keywords) {
        if (pathLower.includes(kw)) kwScore += 10;
        if (symText.includes(kw)) kwScore += 6;
      }
      const inDeg = revCount.get(f) ?? 0;
      const outDeg = node.imports.length;
      const hubScore = Math.min(20, inDeg) + Math.min(15, outDeg);
      return { f, node, inDeg, outDeg, kwScore, totalScore: kwScore * 3 + hubScore };
    });

  const kwMatches = scored
    .filter((x) => x.kwScore > 0)
    .sort((a, b) => b.totalScore - a.totalScore)
    .slice(0, 45);

  const hubMatches = scored
    .filter((x) => !kwMatches.some((k) => k.f === x.f))
    .sort((a, b) => b.outDeg + Math.min(30, b.inDeg) - (a.outDeg + Math.min(30, a.inDeg)))
    .slice(0, 25);

  const combined = [...kwMatches, ...hubMatches];

  const lines = combined.map((x) => {
    const syms = x.node.symbols
      .slice(0, 4)
      .map((s) => `${s.name}@L${s.line}`)
      .join(', ');
    return `- ${x.f} (lines=${x.node.lineCount}, refs=${x.inDeg}, imports=${x.outDeg}${syms ? `, symbols=[${syms}]` : ''})`;
  });

  return {
    summaryText: lines.join('\n'),
    stats: {
      totalPyFiles: graph.totalPyFiles,
      scopedFiles: scoped.length,
      edgeCount,
    },
  };
}

export function hydrateFileMetadata(
  graph: PyDepGraph | null,
  filePath: string
): {
  inDegree: number;
  outDegree: number;
  lineCount: number;
  symbols: PySymbol[];
  importedBySample: string[];
  importsSample: string[];
} {
  if (!graph || !graph.files[filePath]) {
    return {
      inDegree: 0,
      outDegree: 0,
      lineCount: 0,
      symbols: [],
      importedBySample: [],
      importsSample: [],
    };
  }
  const node = graph.files[filePath];
  const importedBy: string[] = [];
  for (const [f, info] of Object.entries(graph.files)) {
    if (info.imports.includes(filePath)) importedBy.push(f);
  }
  return {
    inDegree: importedBy.length,
    outDegree: node.imports.length,
    lineCount: node.lineCount,
    symbols: node.symbols,
    importedBySample: importedBy.slice(0, 4),
    importsSample: node.imports.slice(0, 6),
  };
}

function sanitizeMermaidLabel(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
}

export function buildDeterministicDepDiagram(
  graph: PyDepGraph | null,
  items: Array<{
    filePath: string;
    layer: number;
    symbols?: PySymbol[];
  }>,
  maxNodes = 16
): {
  mermaidCode: string;
  nodeLinks: Record<string, { filePath: string; line?: number; label?: string }>;
  edgeCount: number;
} {
  const subset = items.slice(0, maxNodes);
  const idByFile = new Map<string, string>();
  const nodeLinks: Record<string, { filePath: string; line?: number; label?: string }> = {};

  subset.forEach((it, idx) => {
    const id = `N${idx + 1}`;
    idByFile.set(it.filePath, id);
    const shortName = it.filePath.split('/').slice(-2).join('/');
    const firstSym = it.symbols?.[0];
    nodeLinks[id] = {
      filePath: it.filePath,
      line: firstSym?.line ?? 1,
      label: firstSym ? `${shortName} (${firstSym.name})` : shortName,
    };
  });

  // Group nodes by layer
  const byLayer = new Map<number, typeof subset>();
  for (const it of subset) {
    const list = byLayer.get(it.layer) ?? [];
    list.push(it);
    byLayer.set(it.layer, list);
  }

  const lines: string[] = ['flowchart TD'];
  const sortedLayers = [...byLayer.keys()].sort((a, b) => a - b);

  for (const layer of sortedLayers) {
    lines.push(`  subgraph L${layer}["Layer ${layer}"]`);
    for (const it of byLayer.get(layer)!) {
      const id = idByFile.get(it.filePath)!;
      const base = it.filePath.split('/').pop() ?? it.filePath;
      const dirHint = it.filePath.split('/').slice(-2, -1)[0] ?? '';
      const sym = it.symbols?.[0]?.name;
      const label = sanitizeMermaidLabel(
        sym ? `${dirHint ? `${dirHint}/` : ''}${base} (${sym})` : `${dirHint ? `${dirHint}/` : ''}${base}`
      );
      lines.push(`    ${id}["${label}"]`);
    }
    lines.push('  end');
  }

  let edgeCount = 0;
  const seenEdges = new Set<string>();
  if (graph) {
    for (const it of subset) {
      const srcId = idByFile.get(it.filePath)!;
      const imps = graph.files[it.filePath]?.imports ?? [];
      for (const tgt of imps) {
        const tgtId = idByFile.get(tgt);
        if (tgtId && tgtId !== srcId) {
          const key = `${srcId}->${tgtId}`;
          if (!seenEdges.has(key)) {
            seenEdges.add(key);
            lines.push(`  ${srcId} --> ${tgtId}`);
            edgeCount++;
          }
        }
      }
    }
  }

  // If no direct import edges exist (e.g. cross-process topic guide), show dashed reading sequence links
  if (edgeCount === 0 && subset.length > 1) {
    for (let i = 0; i < subset.length - 1; i++) {
      lines.push(`  N${i + 1} -.-> N${i + 2}`);
      edgeCount++;
    }
  }

  return {
    mermaidCode: lines.join('\n'),
    nodeLinks,
    edgeCount,
  };
}
