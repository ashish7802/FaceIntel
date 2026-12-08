import React, { useMemo, useState } from 'react';
import {
  Search,
  RotateCcw,
  ExternalLink,
  ShieldCheck,
  Clock,
  Layers,
  Image as ImageIcon,
} from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { useWorkspace } from '../context/WorkspaceContext';
import {
  filterIndexedAssets,
  formatTimestampHonest,
  getAssetTimestampByField,
  SUPPORTED_TIMEZONES,
  TIMESTAMP_FIELD_LABELS,
} from '../lib/datetime';
import type { DateTimeSearchFilter, IndexedImageAsset, TimestampField } from '../lib/types';

const DEFAULT_FILTER: DateTimeSearchFilter = {
  query: '',
  timestampField: 'captured_at',
  startDate: '',
  endDate: '',
  startTime: '',
  endTime: '',
  timezone: 'Asia/Kolkata',
  sourceKeys: [],
  licenseFilter: 'all',
  includeDuplicates: false,
};

const ResilientThumbnail: React.FC<{ src: string; alt: string; title: string }> = ({
  src,
  alt,
  title,
}) => {
  const [failed, setFailed] = useState(false);

  if (failed || !src) {
    return (
      <div className="w-full h-full bg-[#0B111E] flex flex-col items-center justify-center p-4 text-center">
        <ImageIcon className="w-6 h-6 text-slate-600 mb-2" />
        <span className="text-[11px] text-slate-500 line-clamp-2">{title}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover object-top"
    />
  );
};

export const ImageSearchView: React.FC<{ initialTab?: 'search' | 'results' }> = ({
  initialTab = 'search',
}) => {
  const {
    assets,
    sources,
    selectedAssetForInspector,
    setSelectedAssetForInspector,
    setActiveScreen,
  } = useWorkspace();

  const [filter, setFilter] = useState<DateTimeSearchFilter>(DEFAULT_FILTER);

  const filteredAssets = useMemo(() => filterIndexedAssets(assets, filter), [assets, filter]);

  const activeAsset: IndexedImageAsset | null =
    selectedAssetForInspector || filteredAssets[0] || assets[0] || null;

  // Build timeline histogram grouped by date for the selected timestamp field
  const timelineData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of filteredAssets) {
      const { iso } = getAssetTimestampByField(item, filter.timestampField);
      const dayKey = iso
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: filter.timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date(iso))
        : 'Date unavailable';
      counts.set(dayKey, (counts.get(dayKey) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [filteredAssets, filter.timestampField, filter.timezone]);

  const toggleSourceKey = (key: string) => {
    setFilter((prev) => ({
      ...prev,
      sourceKeys: prev.sourceKeys.includes(key)
        ? prev.sourceKeys.filter((k) => k !== key)
        : [...prev.sourceKeys, key],
    }));
  };

  const inspectAsset = (asset: IndexedImageAsset) => {
    setSelectedAssetForInspector(asset);
    setActiveScreen('results');
  };

  if (initialTab === 'results') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div>
            <p className="text-xs text-sky-400 font-medium mb-1">Provenance &amp; Metadata Inspector</p>
            <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
              Search Results &amp; Asset Provenance
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              Verify exact source URLs, cryptographic checksums, license terms, and separated
              capture vs. publication timestamps.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveScreen('search')}
            className="px-4 py-2 rounded-lg bg-[#0E1525] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
          >
            Back to Date &amp; Time Search
          </button>
        </div>

        {!activeAsset ? (
          <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-10 text-center">
            <p className="text-sm text-slate-300">No indexed asset selected.</p>
            <button
              type="button"
              onClick={() => setActiveScreen('discovery')}
              className="mt-4 px-4 py-2 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold"
            >
              Sync Permitted Sources
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Selector List */}
            <aside className="lg:col-span-4 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col max-h-[700px]">
              <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Indexed Results ({filteredAssets.length})
                </span>
                <span className="text-[11px] font-mono text-slate-500">{filter.timezone}</span>
              </div>
              <div className="overflow-y-auto divide-y divide-slate-800/70">
                {filteredAssets.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedAssetForInspector(item)}
                    className={`w-full text-left p-3.5 transition-colors flex items-start gap-3 ${
                      activeAsset.id === item.id ? 'bg-sky-500/10' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="w-14 h-14 rounded-lg overflow-hidden shrink-0 border border-slate-800">
                      <ResilientThumbnail src={item.imageUrl} alt={item.title} title={item.title} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-slate-100 line-clamp-2">{item.title}</p>
                      <p className="text-[11px] text-slate-400 mt-1 truncate">{item.sourceName}</p>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
                        {item.license}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </aside>

            {/* Right Deep Provenance Panel */}
            <section className="lg:col-span-8 bg-[#0E1525] border border-slate-800/80 rounded-xl p-6 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
                <div className="md:col-span-5 aspect-4/3 rounded-lg overflow-hidden border border-slate-800 bg-[#070B14]">
                  <ResilientThumbnail
                    src={activeAsset.imageUrl}
                    alt={activeAsset.title}
                    title={activeAsset.title}
                  />
                </div>
                <div className="md:col-span-7 space-y-3">
                  <p className="text-xs text-sky-400 font-medium">
                    {activeAsset.sourceName} · {activeAsset.license}
                  </p>
                  <h2 className="font-display text-lg font-semibold text-slate-50">
                    {activeAsset.title}
                  </h2>
                  <p className="text-xs text-slate-300 leading-relaxed">{activeAsset.description}</p>
                  <div className="text-xs text-slate-400 space-y-1 pt-2">
                    <p>
                      <span className="text-slate-500">Creator:</span> {activeAsset.creator}
                    </p>
                    <p>
                      <span className="text-slate-500">Format &amp; Dimensions:</span>{' '}
                      <span className="font-mono">
                        {activeAsset.mimeType}{' '}
                        {activeAsset.width && activeAsset.height
                          ? `${activeAsset.width}x${activeAsset.height}`
                          : '(dimensions unreported)'}
                      </span>
                    </p>
                    <p className="break-all">
                      <span className="text-slate-500">Provenance URL:</span>{' '}
                      {activeAsset.sourceUrl.startsWith('https://') ? (
                        <a
                          href={activeAsset.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sky-400 hover:underline inline-flex items-center gap-1"
                        >
                          <span>{activeAsset.sourceUrl}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="font-mono text-slate-300">{activeAsset.sourceUrl}</span>
                      )}
                    </p>
                  </div>
                </div>
              </div>

              {/* Separated Timestamps Matrix (Blueprint §16.3) */}
              <div className="border-t border-slate-800/80 pt-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-sky-400" />
                    <span>Separated Timestamps ({filter.timezone})</span>
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    Source: {activeAsset.timestamps.timestampSource} ({activeAsset.timestamps.confidence})
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">Capture date/time</p>
                    <p className="font-mono tabular-nums text-xs text-slate-100 mt-1">
                      {formatTimestampHonest(
                        activeAsset.timestamps.capturedAt,
                        activeAsset.timestamps.capturedHasTime,
                        filter.timezone
                      )}
                    </p>
                  </div>
                  <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">Published date/time</p>
                    <p className="font-mono tabular-nums text-xs text-slate-100 mt-1">
                      {formatTimestampHonest(
                        activeAsset.timestamps.publishedAt,
                        activeAsset.timestamps.publishedHasTime,
                        filter.timezone
                      )}
                    </p>
                  </div>
                  <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">Last updated</p>
                    <p className="font-mono tabular-nums text-xs text-slate-100 mt-1">
                      {formatTimestampHonest(
                        activeAsset.timestamps.modifiedAt,
                        activeAsset.timestamps.modifiedHasTime,
                        filter.timezone
                      )}
                    </p>
                  </div>
                  <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">Discovered date/time</p>
                    <p className="font-mono tabular-nums text-xs text-sky-300 mt-1">
                      {formatTimestampHonest(activeAsset.timestamps.indexedAt, true, filter.timezone)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Cryptographic Integrity & Provenance Events */}
              <div className="border-t border-slate-800/80 pt-5 space-y-3">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-sky-400" />
                  <span>Deduplication &amp; Provenance Chain</span>
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
                  <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3 break-all">
                    <span className="text-slate-500 block text-[11px] mb-1">SHA-256 Checksum</span>
                    <span className="text-slate-300">{activeAsset.checksum}</span>
                  </div>
                  <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3">
                    <span className="text-slate-500 block text-[11px] mb-1">64-bit Perceptual dHash</span>
                    <span className="text-slate-300">{activeAsset.dhash || 'Not computed'}</span>
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  {activeAsset.provenance.map((ev) => (
                    <div
                      key={ev.id}
                      className="text-xs bg-[#070B14] border border-slate-800/80 rounded-lg px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-mono text-sky-300">{ev.eventType}</span>
                        <span className="text-slate-500 mx-2">·</span>
                        <span className="text-slate-300">{ev.notes}</span>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                        {formatTimestampHonest(ev.observedAt, true, filter.timezone)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Firewall Notice (Blueprint §16.6) */}
              <div className="bg-[#0B111E] border border-slate-800 rounded-lg p-3.5 text-xs text-slate-400 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-200">Biometric Isolation Enforced:</strong> Public
                  discovery catalogue assets cannot trigger unrestricted facial identification across
                  the web. To run face comparison against your consented organization gallery, use
                  the purpose-bound Face Detection Workspace.
                </span>
              </div>
            </section>
          </div>
        )}
      </div>
    );
  }

  // Screen 3: Image Search with Full Advanced Date/Time/Timezone Controls & Timeline Histogram
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Timezone-Aware Metadata Search</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Advanced Date &amp; Time Image Search
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Filter permitted indexed imagery by exact capture, publication, modification, or
            discovery time ranges without conflating timestamp types.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setFilter(DEFAULT_FILTER)}
          className="px-3.5 py-2 rounded-lg bg-[#0E1525] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Filters</span>
        </button>
      </div>

      {/* Filter Panel */}
      <section aria-label="Date and time search controls" className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-5">
        {/* Row 1: Text Query + Timestamp Field + Timezone */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-5">
            <label htmlFor="search-query" className="block text-xs font-medium text-slate-300 mb-1.5">
              Keyword / Creator / Description
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                id="search-query"
                type="text"
                value={filter.query}
                onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
                placeholder="Search indexed titles, creators, licenses..."
                className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
              />
            </div>
          </div>

          <div className="md:col-span-4">
            <label htmlFor="timestamp-type" className="block text-xs font-medium text-slate-300 mb-1.5">
              Timestamp Type (Never Conflated)
            </label>
            <select
              id="timestamp-type"
              value={filter.timestampField}
              onChange={(e) =>
                setFilter((f) => ({ ...f, timestampField: e.target.value as TimestampField }))
              }
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 focus:border-sky-500"
            >
              {(Object.keys(TIMESTAMP_FIELD_LABELS) as TimestampField[]).map((key) => (
                <option key={key} value={key}>
                  {TIMESTAMP_FIELD_LABELS[key].label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <label htmlFor="timezone-select" className="block text-xs font-medium text-slate-300 mb-1.5">
              Timezone
            </label>
            <select
              id="timezone-select"
              value={filter.timezone}
              onChange={(e) => setFilter((f) => ({ ...f, timezone: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100 focus:border-sky-500"
            >
              {SUPPORTED_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Row 2: Start Date, Start Time, End Date, End Time, License */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label htmlFor="start-date" className="block text-xs font-medium text-slate-300 mb-1.5">
              Start Date
            </label>
            <input
              id="start-date"
              type="date"
              value={filter.startDate}
              onChange={(e) => setFilter((f) => ({ ...f, startDate: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100 focus:border-sky-500"
            />
          </div>
          <div>
            <label htmlFor="start-time" className="block text-xs font-medium text-slate-300 mb-1.5">
              Start Time
            </label>
            <input
              id="start-time"
              type="time"
              value={filter.startTime}
              onChange={(e) => setFilter((f) => ({ ...f, startTime: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100 focus:border-sky-500"
            />
          </div>
          <div>
            <label htmlFor="end-date" className="block text-xs font-medium text-slate-300 mb-1.5">
              End Date
            </label>
            <input
              id="end-date"
              type="date"
              value={filter.endDate}
              onChange={(e) => setFilter((f) => ({ ...f, endDate: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100 focus:border-sky-500"
            />
          </div>
          <div>
            <label htmlFor="end-time" className="block text-xs font-medium text-slate-300 mb-1.5">
              End Time
            </label>
            <input
              id="end-time"
              type="time"
              value={filter.endTime}
              onChange={(e) => setFilter((f) => ({ ...f, endTime: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100 focus:border-sky-500"
            />
          </div>
          <div>
            <label htmlFor="license-filter" className="block text-xs font-medium text-slate-300 mb-1.5">
              License Filter
            </label>
            <select
              id="license-filter"
              value={filter.licenseFilter}
              onChange={(e) => setFilter((f) => ({ ...f, licenseFilter: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 focus:border-sky-500"
            >
              <option value="all">All Permitted Licenses</option>
              <option value="public domain">Public Domain</option>
              <option value="cc">Creative Commons (CC)</option>
              <option value="organization">Organization-Owned</option>
            </select>
          </div>
        </div>

        {/* Row 3: Source Selection Segmented Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400 mr-1">Sources:</span>
            <button
              type="button"
              onClick={() => setFilter((f) => ({ ...f, sourceKeys: [] }))}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                filter.sourceKeys.length === 0
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-[#070B14] border border-slate-800 text-slate-300 hover:text-slate-100'
              }`}
            >
              All Connected ({sources.length})
            </button>
            {sources.map((src) => {
              const active = filter.sourceKeys.includes(src.sourceKey);
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => toggleSourceKey(src.sourceKey)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-sky-500 text-slate-950'
                      : 'bg-[#070B14] border border-slate-800 text-slate-300 hover:text-slate-100'
                  }`}
                >
                  {src.name.replace(' Official API', '').replace(' API', '')}
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-slate-400">
            {TIMESTAMP_FIELD_LABELS[filter.timestampField].help}
          </p>
        </div>
      </section>

      {/* Timeline Visualization */}
      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            Timeline Distribution · {TIMESTAMP_FIELD_LABELS[filter.timestampField].label} ({filter.timezone})
          </h2>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {filteredAssets.length} matching records
          </span>
        </div>
        {timelineData.length === 0 ? (
          <div className="h-32 flex items-center justify-center text-xs text-slate-500">
            No timeline points for current filter selection.
          </div>
        ) : (
          <div className="h-44 w-full min-w-0">
            <ResponsiveContainer width="100%" height={176} minWidth={0}>
              <BarChart data={timelineData} margin={{ top: 4, right: 12, left: -16, bottom: 0 }}>
                <XAxis
                  dataKey="date"
                  tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                  axisLine={{ stroke: '#1e293b' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#070B14',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#f1f5f9',
                  }}
                />
                <Bar dataKey="count" fill="#38bdf8" radius={[4, 4, 0, 0]} maxBarSize={42} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Results Gallery */}
      {filteredAssets.length === 0 ? (
        <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-10 text-center space-y-2">
          <p className="text-sm font-medium text-slate-200">
            No result in the connected and permitted catalogue.
          </p>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            A result of zero means no indexed item matched your active filters within connected
            permitted sources—not that an image does not exist anywhere online. Note that filtering
            by Capture date/time excludes assets whose source did not supply a capture timestamp.
          </p>
        </div>
      ) : (
        <section
          aria-label="Indexed image gallery"
          className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5"
        >
          {filteredAssets.map((item) => (
            <article
              key={item.id}
              className="bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col justify-between"
            >
              <div>
                <div className="aspect-16/10 bg-[#070B14] border-b border-slate-800/80 overflow-hidden">
                  <ResilientThumbnail src={item.imageUrl} alt={item.title} title={item.title} />
                </div>

                <div className="p-4 space-y-2.5">
                  <div className="text-[11px] text-slate-400 flex items-center gap-1.5 truncate">
                    <span className="text-sky-400 font-medium truncate">{item.sourceName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{item.license}</span>
                  </div>

                  <h3 className="font-display text-sm font-semibold text-slate-100 line-clamp-2">
                    {item.title}
                  </h3>

                  <div className="pt-1 space-y-1 text-[11px] font-mono tabular-nums text-slate-400">
                    <p>
                      <span className="text-slate-500">Capture: </span>
                      <span className="text-slate-200">
                        {formatTimestampHonest(
                          item.timestamps.capturedAt,
                          item.timestamps.capturedHasTime,
                          filter.timezone
                        )}
                      </span>
                    </p>
                    <p>
                      <span className="text-slate-500">Published: </span>
                      <span>
                        {formatTimestampHonest(
                          item.timestamps.publishedAt,
                          item.timestamps.publishedHasTime,
                          filter.timezone
                        )}
                      </span>
                    </p>
                    <p>
                      <span className="text-slate-500">Discovered: </span>
                      <span>{formatTimestampHonest(item.timestamps.indexedAt, true, filter.timezone)}</span>
                    </p>
                  </div>
                </div>
              </div>

              <div className="px-4 py-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 truncate">{item.creator}</span>
                <button
                  type="button"
                  onClick={() => inspectAsset(item)}
                  className="text-xs font-medium text-sky-400 hover:text-sky-300 whitespace-nowrap shrink-0"
                >
                  Inspect Provenance
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};
