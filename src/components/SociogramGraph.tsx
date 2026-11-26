import { useState } from 'react';
import type { SociometryAnalysis, SociometryCategory } from '../lib/bkLogic';
import { StatusBadge } from './ui';

const CATEGORY_STYLE: Record<
  SociometryCategory,
  { fill: string; stroke: string; label: string; badge: 'teal' | 'neutral' | 'warning' | 'danger' }
> = {
  Star: { fill: '#0F766E', stroke: '#0D5D57', label: 'Star (Populer)', badge: 'teal' },
  Average: { fill: '#334155', stroke: '#1E293B', label: 'Average (Normal)', badge: 'neutral' },
  Neglected: { fill: '#D97706', stroke: '#B45309', label: 'Neglected (Terabaikan)', badge: 'warning' },
  Isolated: { fill: '#64748B', stroke: '#334155', label: 'Isolated (Terisolir)', badge: 'warning' },
  Rejected: { fill: '#DC2626', stroke: '#991B1B', label: 'Rejected (Ditolak)', badge: 'danger' },
};

function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts[0].slice(0, 10);
}

export function SociogramGraph({ analysis }: { analysis: SociometryAnalysis }) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const nodeMap = new Map(analysis.nodes.map((n) => [n.student.id, n]));
  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {(['Star', 'Average', 'Neglected', 'Isolated', 'Rejected'] as SociometryCategory[]).map((cat) => (
            <StatusBadge key={cat} tone={CATEGORY_STYLE[cat].badge}>
              {CATEGORY_STYLE[cat].label}: <strong className="tabular-nums">{analysis.summary[cat]}</strong>
            </StatusBadge>
          ))}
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
        <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2 lg:col-span-3">
          <svg
            viewBox="0 0 600 460"
            className="h-auto w-full select-none"
            role="img"
            aria-label="Grafik jejaring sosiogram kelas"
          >
            <defs>
              <marker id="arrow-pos" markerWidth="8" markerHeight="8" refX="20" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#0F766E" />
              </marker>
              <marker id="arrow-neg" markerWidth="8" markerHeight="8" refX="20" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#DC2626" />
              </marker>
            </defs>

            {/* Cincin referensi visual */}
            <ellipse cx={300} cy={230} rx={75} ry={62} fill="none" stroke="#CBD5E1" strokeDasharray="3 4" />
            <ellipse cx={300} cy={230} rx={155} ry={125} fill="none" stroke="#CBD5E1" strokeDasharray="3 4" />
            <ellipse cx={300} cy={230} rx={242} ry={185} fill="none" stroke="#CBD5E1" strokeDasharray="3 4" />

            {/* Garis hubungan */}
            {analysis.edges.map((edge, idx) => {
              const from = nodeMap.get(edge.fromId);
              const to = nodeMap.get(edge.toId);
              if (!from || !to) return null;
              const isRelated = selectedId === null || edge.fromId === selectedId || edge.toId === selectedId;
              const opacity = isRelated ? (edge.kind === 'positive' ? 0.65 : 0.75) : 0.12;
              return (
                <line
                  key={`${edge.fromId}-${edge.toId}-${edge.kind}-${idx}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={edge.kind === 'positive' ? '#0F766E' : '#DC2626'}
                  strokeWidth={selectedId !== null && isRelated ? 2.2 : 1.3}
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
                  aria-label={`${node.student.full_name}, kategori ${node.category}, dipilih ${node.chosenCount} kali, ditolak ${node.rejectedCount} kali`}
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
                    {shortName(node.student.full_name)}
                  </text>
                </g>
              );
            })}
          </svg>
          <p className="px-2 pb-1 text-[11px] text-[#475569]">
            Garis hijau solid = pilihan teman • Garis merah putus-putus = penolakan • Klik simpul siswa untuk menyorot jejaringnya.
          </p>
        </div>

        <div className="max-h-[420px] overflow-y-auto rounded-xl border border-[#E2E8F0] lg:col-span-2">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
              <tr>
                <th className="px-3 py-2.5">Siswa</th>
                <th className="px-2 py-2.5 text-center">+</th>
                <th className="px-2 py-2.5 text-center">-</th>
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
                    <td className="px-3 py-2 font-medium text-[#0F172A]">{n.student.full_name}</td>
                    <td className="px-2 py-2 text-center font-semibold text-[#0F766E] tabular-nums">
                      {n.chosenCount}
                    </td>
                    <td className="px-2 py-2 text-center font-semibold text-[#DC2626] tabular-nums">
                      {n.rejectedCount}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone={CATEGORY_STYLE[n.category].badge}>{n.category}</StatusBadge>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
