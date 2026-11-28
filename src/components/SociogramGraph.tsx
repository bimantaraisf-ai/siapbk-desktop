import { useState } from 'react';
import { ShieldAlert, Users } from 'lucide-react';
import {
  buildDuplicateNameClassSet,
  formatStudentOptionLabel,
  normalizeClassToken,
  normalizeStudentNameToken,
  type SociometryAnalysis,
  type SociometryCategory,
} from '../lib/bkLogic';
import { StatusBadge } from './ui';

const CATEGORY_STYLE: Record<
  SociometryCategory,
  { fill: string; label: string; badge: 'teal' | 'neutral' | 'warning' | 'danger' }
> = {
  Star: { fill: '#0F766E', label: 'Star (Populer)', badge: 'teal' },
  Average: { fill: '#334155', label: 'Average (Normal)', badge: 'neutral' },
  Neglected: { fill: '#D97706', label: 'Neglected (Terabaikan)', badge: 'warning' },
  Isolated: { fill: '#64748B', label: 'Isolated (Terisolir)', badge: 'warning' },
  Rejected: { fill: '#DC2626', label: 'Rejected (Ditolak)', badge: 'danger' },
};

function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts[0].slice(0, 10);
}

export function SociogramGraph({ analysis }: { analysis: SociometryAnalysis }) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [showMatrix, setShowMatrix] = useState(true);
  const nodeMap = new Map(analysis.nodes.map((n) => [n.student.id, n]));
  const dupNameClassSet = buildDuplicateNameClassSet(analysis.nodes.map((n) => n.student));
  const formatNodeName = (st: SociometryAnalysis['nodes'][number]['student']) =>
    formatStudentOptionLabel(st, dupNameClassSet, { includeClass: false });
  const getSvgShortLabel = (st: SociometryAnalysis['nodes'][number]['student']) => {
    const base = shortName(st.full_name);
    const isDup = dupNameClassSet.has(
      `${normalizeStudentNameToken(st.full_name)}|${normalizeClassToken(st.class_name)}`,
    );
    if (!isDup) return base;
    const tag = st.nisn?.trim()
      ? st.nisn.trim().slice(-4)
      : st.nis?.trim()
        ? st.nis.trim().slice(-4)
        : `#${st.id}`;
    return `${base} (${tag})`;
  };
  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;

  const selectedIncoming = selectedNode
    ? analysis.edges.filter((e) => e.toId === selectedNode.student.id)
    : [];
  const selectedOutgoing = selectedNode
    ? analysis.edges.filter((e) => e.fromId === selectedNode.student.id)
    : [];

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <strong>Etika & Kerahasiaan BK:</strong> JANGAN proyeksikan atau tampilkan Target Sociogram maupun Matriks Pilihan ini ke layar kelas atau kepada peserta didik. Hasil sosiometri bersifat rahasia khusus untuk intervensi Guru BK.
        </span>
      </div>

      {/* Ringkasan Indeks Sosiometri */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-medium text-[#475569]">Responden Mengisi</p>
          <p className="mt-0.5 text-lg font-bold text-[#0F172A] tabular-nums">
            {analysis.respondentCount} / {analysis.nodes.length}
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-medium text-[#475569]">Kohesivitas Kelompok (Ik)</p>
          <p className="mt-0.5 text-lg font-bold text-[#0F766E] tabular-nums">
            {analysis.cohesionIndex.toFixed(3)}
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-medium text-[#475569]">Pasangan Mutual (A ↔ B)</p>
          <p className="mt-0.5 text-lg font-bold text-[#0F172A] tabular-nums">
            {analysis.mutualPairs.length} pasang
          </p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <p className="text-[11px] font-medium text-[#475569]">Klik / Subgrup (≥3 siswa)</p>
          <p className="mt-0.5 text-lg font-bold text-[#0F172A] tabular-nums">
            {analysis.cliques.length} kelompok
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {(['Star', 'Average', 'Neglected', 'Isolated', ...(analysis.negativeActive ? ['Rejected' as const] : [])] as SociometryCategory[]).map(
            (cat) => (
              <StatusBadge key={cat} tone={CATEGORY_STYLE[cat].badge}>
                {CATEGORY_STYLE[cat].label}: <strong className="tabular-nums">{analysis.summary[cat]}</strong>
              </StatusBadge>
            ),
          )}
        </div>
        {selectedNode && (
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="font-semibold text-[#0F766E] hover:underline"
          >
            Reset Sorotan ({selectedNode.student.full_name})
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white p-2 lg:col-span-3">
          <svg
            viewBox="0 0 600 460"
            className="h-auto w-full select-none"
            role="img"
            aria-label="Target Sosiogram konsentris kelas"
          >
            <defs>
              <marker id="arrow-pos" markerWidth="8" markerHeight="8" refX="20" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#0F766E" />
              </marker>
              <marker id="arrow-neg" markerWidth="8" markerHeight="8" refX="20" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#DC2626" />
              </marker>
            </defs>

            {/* Cincin Target Sosiogram */}
            <ellipse cx={300} cy={230} rx={242} ry={185} fill="#F8FAFC" stroke="#CBD5E1" strokeDasharray="3 4" />
            <ellipse cx={300} cy={230} rx={155} ry={125} fill="#FFFFFF" stroke="#CBD5E1" strokeDasharray="3 4" />
            <ellipse cx={300} cy={230} rx={75} ry={62} fill="#F0FDFA" stroke="#99F6E4" strokeDasharray="3 4" />
            <text x={300} y={178} textAnchor="middle" fill="#0F766E" fontSize="9.5" fontWeight="600">
              Pusat (Star)
            </text>
            <text x={300} y={114} textAnchor="middle" fill="#64748B" fontSize="9">
              Average
            </text>
            <text x={300} y={55} textAnchor="middle" fill="#64748B" fontSize="9">
              Neglected / Isolated
            </text>

            {/* Garis hubungan */}
            {analysis.edges.map((edge, idx) => {
              const from = nodeMap.get(edge.fromId);
              const to = nodeMap.get(edge.toId);
              if (!from || !to) return null;
              const isRelated = selectedId === null || edge.fromId === selectedId || edge.toId === selectedId;
              const opacity = isRelated ? (edge.kind === 'positive' ? 0.72 : 0.8) : 0.08;
              return (
                <line
                  key={`${edge.fromId}-${edge.toId}-${edge.kind}-${idx}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={edge.kind === 'positive' ? '#0F766E' : '#DC2626'}
                  strokeWidth={selectedId !== null && isRelated ? 2.3 : 1.3}
                  strokeDasharray={edge.kind === 'negative' ? '5 4' : undefined}
                  opacity={opacity}
                  markerEnd={edge.kind === 'positive' ? 'url(#arrow-pos)' : 'url(#arrow-neg)'}
                />
              );
            })}

            {/* Simpul siswa */}
            {analysis.nodes.map((node) => {
              const cfg = CATEGORY_STYLE[node.category];
              const isSelected = selectedId === node.student.id;
              return (
                <g
                  key={node.student.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`${node.student.full_name}, ${node.category}, Ip=${node.ip.toFixed(2)}`}
                  onClick={() => setSelectedId((cur) => (cur === node.student.id ? null : node.student.id))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId((cur) => (cur === node.student.id ? null : node.student.id));
                    }
                  }}
                  className="cursor-pointer focus:outline-none"
                >
                  {node.category === 'Isolated' && (
                    <circle cx={node.x} cy={node.y} r={22} fill="none" stroke="#64748B" strokeDasharray="3 2" strokeWidth={1.5} />
                  )}
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={isSelected ? 19 : 16}
                    fill={cfg.fill}
                    stroke={isSelected ? '#0F172A' : '#FFFFFF'}
                    strokeWidth={isSelected ? 3 : 2}
                  />
                  <text
                    x={node.x}
                    y={node.y + 4}
                    textAnchor="middle"
                    fill="#FFFFFF"
                    fontSize="10"
                    fontWeight="700"
                  >
                    {node.category === 'Star' ? `★${node.chosenCount}` : node.chosenCount}
                  </text>
                  <text
                    x={node.x}
                    y={node.y + 30}
                    textAnchor="middle"
                    fill="#0F172A"
                    fontSize="10.5"
                    fontWeight="600"
                  >
                    {getSvgShortLabel(node.student)}
                  </text>
                </g>
              );
            })}
          </svg>
          <p className="px-2 pb-1 text-[11px] text-[#475569]">
            Garis hijau = pilihan positif • Garis merah putus-putus = penolakan • Klik 1 simpul siswa untuk menyorot jejaring masuk/keluarnya.
          </p>
          {selectedNode && (
            <div className="mt-2 rounded-lg border border-[#CCFBF1] bg-[#F0FDFA] p-3 text-xs text-[#0F172A]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-[#0F766E]">
                  Sorotan Siswa: {formatNodeName(selectedNode.student)} ({selectedNode.category})
                </p>
                <span className="font-mono text-[11px] text-[#334155]">
                  Ip={selectedNode.ip.toFixed(3)}
                  {analysis.negativeActive ? ` • Ir=${selectedNode.ir.toFixed(3)}` : ''}
                  {analysis.weightingMode === 'rank' ? ` • Bobot=${selectedNode.weightedScore}` : ''}
                </span>
              </div>
              <p className="mt-1 text-[#334155]">
                <strong>Dipilih oleh ({selectedIncoming.filter((e) => e.kind === 'positive').length}):</strong>{' '}
                {selectedIncoming
                  .filter((e) => e.kind === 'positive')
                  .map((e) => {
                    const st = nodeMap.get(e.fromId)?.student;
                    return `${st ? formatNodeName(st) : ''} (#${e.rank})`;
                  })
                  .join(', ') || 'Belum ada pemilih'}
              </p>
              <p className="mt-0.5 text-[#334155]">
                <strong>Memilih ({selectedOutgoing.filter((e) => e.kind === 'positive').length}):</strong>{' '}
                {selectedOutgoing
                  .filter((e) => e.kind === 'positive')
                  .map((e) => {
                    const st = nodeMap.get(e.toId)?.student;
                    return `${st ? formatNodeName(st) : ''} (#${e.rank})`;
                  })
                  .join(', ') || 'Belum mengisi'}
              </p>
              {selectedOutgoing.some((e) => e.reason) && (
                <p className="mt-0.5 text-[#475569]">
                  <strong>Alasan:</strong> {selectedOutgoing.find((e) => e.reason)?.reason}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="max-h-[450px] overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white lg:col-span-2">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
              <tr>
                <th className="px-3 py-2.5">Siswa</th>
                <th className="px-2 py-2.5 text-center" title="Indeks Pemilihan">Ip</th>
                {analysis.negativeActive && (
                  <th className="px-2 py-2.5 text-center" title="Indeks Penolakan">Ir</th>
                )}
                {analysis.weightingMode === 'rank' && (
                  <th className="px-2 py-2.5 text-center">Bobot</th>
                )}
                <th className="px-3 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {analysis.nodes
                .slice()
                .sort((a, b) => b.netScore - a.netScore || b.chosenCount - a.chosenCount)
                .map((n) => (
                  <tr
                    key={n.student.id}
                    onClick={() => setSelectedId((cur) => (cur === n.student.id ? null : n.student.id))}
                    className={`cursor-pointer hover:bg-slate-50 ${
                      selectedId === n.student.id ? 'bg-[#F0FDFA]' : ''
                    }`}
                  >
                    <td className="px-3 py-2 font-medium text-[#0F172A]">
                      <div>{formatNodeName(n.student)}</div>
                      {!n.hasSubmitted && (
                        <span className="text-[10px] font-normal text-[#D97706]">Belum mengisi</span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-center font-semibold text-[#0F766E] tabular-nums">
                      {n.ip.toFixed(2)}
                    </td>
                    {analysis.negativeActive && (
                      <td className="px-2 py-2 text-center font-semibold text-[#DC2626] tabular-nums">
                        {n.ir.toFixed(2)}
                      </td>
                    )}
                    {analysis.weightingMode === 'rank' && (
                      <td className="px-2 py-2 text-center font-semibold text-[#334155] tabular-nums">
                        {n.weightedScore}
                      </td>
                    )}
                    <td className="px-3 py-2">
                      <StatusBadge tone={CATEGORY_STYLE[n.category].badge}>{n.category}</StatusBadge>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mutual Pairs & Cliques */}
      {(analysis.mutualPairs.length > 0 || analysis.cliques.length > 0) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
            <p className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
              <Users className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              <span>Pasangan Mutual ({analysis.mutualPairs.length})</span>
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {analysis.mutualPairs.length === 0 ? (
                <span className="text-[#64748B]">Belum ada pasangan saling memilih.</span>
              ) : (
                analysis.mutualPairs.map((pair) => {
                  const aSt = nodeMap.get(pair.aId)?.student;
                  const bSt = nodeMap.get(pair.bId)?.student;
                  return (
                    <span
                      key={`${pair.aId}-${pair.bId}`}
                      className="rounded-full border border-[#99F6E4] bg-[#F0FDFA] px-2.5 py-1 text-[11px] font-medium text-[#0F766E]"
                    >
                      {aSt ? getSvgShortLabel(aSt) : shortName(pair.aName)} ↔{' '}
                      {bSt ? getSvgShortLabel(bSt) : shortName(pair.bName)}
                    </span>
                  );
                })
              )}
            </div>
          </div>
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
            <p className="font-semibold text-[#0F172A]">Klik / Subgrup Saling Memilih ({analysis.cliques.length})</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {analysis.cliques.length === 0 ? (
                <span className="text-[#64748B]">Tidak terdeteksi klik tertutup (≥3 siswa).</span>
              ) : (
                analysis.cliques.map((c, idx) => (
                  <span
                    key={c.memberIds.join('-')}
                    className="rounded-full border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#334155]"
                  >
                    Klik #{idx + 1}:{' '}
                    {c.memberIds
                      .map((id, i) => {
                        const st = nodeMap.get(id)?.student;
                        return st ? getSvgShortLabel(st) : shortName(c.memberNames[i] ?? '');
                      })
                      .join(', ')}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Matriks N x N */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-4 py-2.5">
          <p className="text-xs font-semibold text-[#0F172A]">
            Matriks Pilihan Sosiometri ({analysis.nodes.length} × {analysis.nodes.length})
          </p>
          <button
            type="button"
            onClick={() => setShowMatrix((v) => !v)}
            className="text-xs font-medium text-[#0F766E] hover:underline"
          >
            {showMatrix ? 'Sembunyikan Matriks' : 'Tampilkan Matriks'}
          </button>
        </div>
        {showMatrix && (
          <div className="max-h-96 overflow-auto">
            <table className="w-full border-collapse text-center text-[11px]">
              <thead className="sticky top-0 bg-[#F8FAFC] text-[#475569]">
                <tr>
                  <th className="sticky left-0 z-10 border-b border-r border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-left">
                    Pemilih \ Dipilih
                  </th>
                  {analysis.nodes.map((col, idx) => (
                    <th key={col.student.id} className="border-b border-[#E2E8F0] px-2 py-2" title={formatNodeName(col.student)}>
                      {idx + 1}. {getSvgShortLabel(col.student)}
                    </th>
                  ))}
                  <th className="border-b border-l border-[#E2E8F0] px-2 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {analysis.nodes.map((row, rIdx) => (
                  <tr key={row.student.id} className="hover:bg-slate-50">
                    <td className="sticky left-0 z-10 border-r border-[#E2E8F0] bg-white px-3 py-1.5 text-left font-medium text-[#0F172A]" title={formatNodeName(row.student)}>
                      {rIdx + 1}. {getSvgShortLabel(row.student)}
                    </td>
                    {analysis.nodes.map((col) => {
                      if (row.student.id === col.student.id) {
                        return (
                          <td key={col.student.id} className="bg-slate-100 px-1.5 py-1.5 text-[#94A3B8]">
                            —
                          </td>
                        );
                      }
                      const edge = analysis.edges.find(
                        (e) => e.fromId === row.student.id && e.toId === col.student.id,
                      );
                      if (!edge) {
                        return (
                          <td key={col.student.id} className="px-1.5 py-1.5 text-[#CBD5E1]">
                            ·
                          </td>
                        );
                      }
                      return edge.kind === 'positive' ? (
                        <td
                          key={col.student.id}
                          className="bg-[#F0FDFA] px-1.5 py-1.5 font-bold text-[#0F766E]"
                          title={`Pilihan #${edge.rank} (bobot ${edge.weight})`}
                        >
                          {edge.rank}
                        </td>
                      ) : (
                        <td
                          key={col.student.id}
                          className="bg-[#FEF2F2] px-1.5 py-1.5 font-bold text-[#DC2626]"
                          title="Pilihan negatif"
                        >
                          ×
                        </td>
                      );
                    })}
                    <td className="border-l border-[#E2E8F0] px-2 py-1.5 text-[10px]">
                      {row.hasSubmitted ? (
                        <span className="font-semibold text-[#0F766E]">Mengisi</span>
                      ) : (
                        <span className="font-medium text-[#D97706]">Belum mengisi</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
