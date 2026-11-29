import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  Clock,
  Layers,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  XCircle,
  Loader2,
  Filter,
  Info
} from "lucide-react";
import { auth } from "../../firebase";

interface HubExamItem {
  examId: string;
  examName: string;
  className: string;
  section: string;
  academicYear: string;
  workflowMode: string;
  rawStatus: string;
  readinessStatus: "PUBLISHED" | "READY" | "PARTIAL_PUBLISHED" | "DRAFT" | "INCOMPLETE";
  canBulkPublish: boolean;
  validationReason: string;
  canonicalExamCycleKey: string;
  preparationCycle: number;
  totalStudents: number;
  completeStudents: number;
  incompleteStudents: number;
  publishedAt: string | null;
}

interface HubBatchRecord {
  publicationBatchId: string;
  status: string;
  createdAt: string | null;
  completedAt: string | null;
  publishedCount: number;
  rejectedCount: number;
  totalPublishedStudents: number;
  digestSummary?: {
    guardianDigestsAccepted?: number;
    guardianDigestsWaiting?: number;
    guardianDigestsFailed?: number;
    guardianDigestsBounced?: number;
  } | null;
}

interface DigestStats {
  totalDigests: number;
  waitingForSiblings: number;
  processing: number;
  accepted: number;
  failed: number;
  bounced: number;
  unconfigured: number;
  haltedUnpublished: number;
}

interface BulkPublishReport {
  success: boolean;
  partialSuccess?: boolean;
  publicationBatchId?: string;
  message?: string;
  error?: string;
  publishedExams: Array<{
    examId: string;
    examName: string;
    className: string;
    section: string;
    publishedStudentCount: number;
  }>;
  rejectedExams: Array<{
    examId: string;
    examName: string;
    className: string;
    section: string;
    reason: string;
  }>;
}

interface BulkPublicationCenterTabProps {
  setStatus?: (status: { type: "success" | "error" | "info"; message: string } | null) => void;
}

export const BulkPublicationCenterTab: React.FC<BulkPublicationCenterTabProps> = ({ setStatus }) => {
  const [exams, setExams] = useState<HubExamItem[]>([]);
  const [batches, setBatches] = useState<HubBatchRecord[]>([]);
  const [digestStats, setDigestStats] = useState<DigestStats>({
    totalDigests: 0,
    waitingForSiblings: 0,
    processing: 0,
    accepted: 0,
    failed: 0,
    bounced: 0,
    unconfigured: 0,
    haltedUnpublished: 0
  });
  const [academicYears, setAcademicYears] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [searchText, setSearchText] = useState("");
  const [filterYear, setFilterYear] = useState("ALL");
  const [filterMode, setFilterMode] = useState("ALL");
  const [filterStatus, setFilterStatus] = useState("ALL");

  // Selection & Publication state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishReport, setPublishReport] = useState<BulkPublishReport | null>(null);

  const fetchHub = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Admin authentication required.");
      const token = await user.getIdToken();
      const res = await fetch("/api/results/publication-hub", {
        headers: { Authorization: `Bearer ${token}` }
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Failed to load publication center (${res.status})`);
      }
      setExams(Array.isArray(json.exams) ? json.exams : []);
      setBatches(Array.isArray(json.batches) ? json.batches : []);
      if (json.digestStats) setDigestStats(json.digestStats);
      setAcademicYears(Array.isArray(json.academicYears) ? json.academicYears : []);
      // Prune any selected IDs that are no longer ready
      setSelectedIds((prev) => {
        const readySet = new Set(
          (Array.isArray(json.exams) ? json.exams : [])
            .filter((e: HubExamItem) => e.canBulkPublish)
            .map((e: HubExamItem) => e.examId)
        );
        return prev.filter((id) => readySet.has(id));
      });
    } catch (err: any) {
      setErrorMsg(err?.message || "Unable to load bulk publication overview.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchHub();
  }, [fetchHub]);

  const filteredExams = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return exams.filter((e) => {
      if (filterYear !== "ALL" && e.academicYear !== filterYear) return false;
      if (filterMode !== "ALL" && e.workflowMode !== filterMode) return false;
      if (filterStatus !== "ALL" && e.readinessStatus !== filterStatus) return false;
      if (q) {
        const hay = `${e.examName} class ${e.className} ${e.section} ${e.examId} ${e.academicYear}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [exams, searchText, filterYear, filterMode, filterStatus]);

  const readyFilteredExams = useMemo(
    () => filteredExams.filter((e) => e.canBulkPublish),
    [filteredExams]
  );

  const selectedExams = useMemo(
    () => exams.filter((e) => selectedIds.includes(e.examId)),
    [exams, selectedIds]
  );

  const readyTotalCount = useMemo(
    () => exams.filter((e) => e.readinessStatus === "READY").length,
    [exams]
  );
  const publishedTotalCount = useMemo(
    () => exams.filter((e) => e.readinessStatus === "PUBLISHED").length,
    [exams]
  );

  const toggleExamSelection = (examId: string) => {
    setSelectedIds((prev) =>
      prev.includes(examId) ? prev.filter((id) => id !== examId) : [...prev, examId]
    );
  };

  const handleSelectAllReady = () => {
    setSelectedIds(readyFilteredExams.map((e) => e.examId));
  };

  const handleClearSelection = () => {
    setSelectedIds([]);
  };

  const executeBulkPublish = async () => {
    if (selectedIds.length === 0 || publishing) return;
    setPublishing(true);
    setPublishReport(null);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("Admin session expired. Please sign in again.");
      const token = await user.getIdToken();
      const batchId = `batch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

      const res = await fetch("/api/results/publish-batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          examIds: selectedIds,
          publicationBatchId: batchId,
          autoApproveStandalone: true
        })
      });
      const json = await res.json().catch(() => ({}));
      const report: BulkPublishReport = {
        success: Boolean(res.ok && json.success),
        partialSuccess: Boolean(json.partialSuccess),
        publicationBatchId: json.publicationBatchId || batchId,
        message: json.message,
        error: json.error,
        publishedExams: Array.isArray(json.publishedExams) ? json.publishedExams : [],
        rejectedExams: Array.isArray(json.rejectedExams) ? json.rejectedExams : []
      };
      setPublishReport(report);
      setShowConfirmModal(false);

      if (report.success) {
        setSelectedIds([]);
        setStatus?.({
          type: "success",
          message: report.message || `Published ${report.publishedExams.length} examination(s) successfully.`
        });
      } else {
        setStatus?.({
          type: "error",
          message: report.error || "Bulk publication was blocked by validation checks."
        });
      }

      await fetchHub();
    } catch (err: any) {
      setShowConfirmModal(false);
      setPublishReport({
        success: false,
        error: err?.message || "Bulk publication request failed.",
        publishedExams: [],
        rejectedExams: []
      });
    } finally {
      setPublishing(false);
    }
  };

  const renderStatusBadge = (status: HubExamItem["readinessStatus"]) => {
    switch (status) {
      case "READY":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="w-3.5 h-3.5" /> Ready
          </span>
        );
      case "PUBLISHED":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
            <ShieldCheck className="w-3.5 h-3.5" /> Published
          </span>
        );
      case "PARTIAL_PUBLISHED":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
            <Clock className="w-3.5 h-3.5" /> Partial
          </span>
        );
      case "INCOMPLETE":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
            <AlertTriangle className="w-3.5 h-3.5" /> Incomplete
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
            <Clock className="w-3.5 h-3.5" /> Draft
          </span>
        );
    }
  };

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden" data-testid="bulk-publication-center">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="min-w-0">
          <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <Layers className="w-5 h-5 text-blue-700 shrink-0" />
            <span>Bulk Result Publication &amp; Parent Digest Monitor</span>
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Publish validated Share Mode and Standalone Mode classes individually or together. Consolidated Nepali parent emails dispatch automatically once all eligible children in an examination cycle are published.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchHub()}
          disabled={loading}
          className="erp-btn erp-btn-ghost border border-slate-200 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold text-slate-700 self-start sm:self-auto shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh Status</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Ready to Publish</p>
          <p className="text-2xl font-black text-emerald-700 tabular-nums mt-1" data-testid="kpi-ready-count">
            {readyTotalCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Validated classes eligible now</p>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Published Classes</p>
          <p className="text-2xl font-black text-blue-700 tabular-nums mt-1" data-testid="kpi-published-count">
            {publishedTotalCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Live on student &amp; parent portal</p>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Waiting for Siblings</p>
          <p className="text-2xl font-black text-amber-700 tabular-nums mt-1" data-testid="kpi-waiting-digests">
            {digestStats.waitingForSiblings}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Multi-child families consolidating</p>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Digests Accepted</p>
          <p className="text-2xl font-black text-slate-900 tabular-nums mt-1" data-testid="kpi-accepted-digests">
            {digestStats.accepted}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {digestStats.failed + digestStats.bounced > 0
              ? `${digestStats.failed} failed • ${digestStats.bounced} bounced`
              : "Auto-dispatched upon cycle completion"}
          </p>
        </div>
      </div>

      {/* Automatic Digest Policy Notice */}
      <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3.5 flex items-start gap-3 text-xs sm:text-sm text-blue-950">
        <Info className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="font-bold">Automatic Parent Email Policy:</strong> No manual email sending is required. Each verified guardian receives one consolidated Nepali-first email per examination cycle as soon as all eligible children in that family have published results.
        </p>
      </div>

      {/* Bulk Publish Result Banner */}
      {publishReport && (
        <div
          className={`rounded-xl border p-4 space-y-3 ${
            publishReport.success && !publishReport.partialSuccess
              ? "bg-emerald-50 border-emerald-200 text-emerald-950"
              : publishReport.partialSuccess
                ? "bg-amber-50 border-amber-200 text-amber-950"
                : "bg-red-50 border-red-200 text-red-950"
          }`}
          data-testid="bulk-publish-report"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-black">
                {publishReport.success && !publishReport.partialSuccess
                  ? "Bulk Publication Completed"
                  : publishReport.partialSuccess
                    ? "Bulk Publication Partially Completed"
                    : "Bulk Publication Blocked"}
              </h3>
              <p className="text-xs mt-0.5">{publishReport.message || publishReport.error}</p>
            </div>
            <button
              type="button"
              onClick={() => setPublishReport(null)}
              className="text-xs font-bold underline shrink-0"
            >
              Dismiss
            </button>
          </div>
          {publishReport.publishedExams.length > 0 && (
            <div className="text-xs space-y-1">
              <p className="font-bold">Published ({publishReport.publishedExams.length}):</p>
              <ul className="list-disc pl-5 space-y-0.5">
                {publishReport.publishedExams.map((p) => (
                  <li key={p.examId}>
                    Class {p.className} ({p.section}) — {p.examName} ({p.publishedStudentCount} students)
                  </li>
                ))}
              </ul>
            </div>
          )}
          {publishReport.rejectedExams.length > 0 && (
            <div className="text-xs space-y-1">
              <p className="font-bold">Rejected ({publishReport.rejectedExams.length}):</p>
              <ul className="list-disc pl-5 space-y-0.5">
                {publishReport.rejectedExams.map((r) => (
                  <li key={r.examId}>
                    Class {r.className || "-"} — {r.examName}: {r.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Filter & Bulk Action Controls */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search class, section, exam..."
              aria-label="Search examinations"
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <select
            value={filterYear}
            onChange={(e) => setFilterYear(e.target.value)}
            aria-label="Filter by academic year"
            className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Academic Years</option>
            {academicYears.map((yr) => (
              <option key={yr} value={yr}>
                Academic Year {yr} BS
              </option>
            ))}
          </select>

          <select
            value={filterMode}
            onChange={(e) => setFilterMode(e.target.value)}
            aria-label="Filter by workflow mode"
            className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Workflow Modes</option>
            <option value="CONNECTED">Share Mode</option>
            <option value="STANDALONE">Standalone Mode</option>
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            aria-label="Filter by readiness status"
            className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Statuses</option>
            <option value="READY">Ready to Publish</option>
            <option value="DRAFT">Draft / Pending Approval</option>
            <option value="INCOMPLETE">Incomplete Marks</option>
            <option value="PARTIAL_PUBLISHED">Partially Published</option>
            <option value="PUBLISHED">Already Published</option>
          </select>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2 border-t border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSelectAllReady}
              disabled={readyFilteredExams.length === 0}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              Select All Ready ({readyFilteredExams.length})
            </button>
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={handleClearSelection}
                className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Clear ({selectedIds.length})
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={selectedIds.length === 0 || publishing}
            onClick={() => setShowConfirmModal(true)}
            data-testid="open-bulk-publish-btn"
            className="erp-btn erp-btn-primary px-4 py-2 rounded-lg text-xs sm:text-sm font-bold disabled:opacity-50 w-full sm:w-auto justify-center"
          >
            {publishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span>
              Publish Selected ({selectedIds.length})
            </span>
          </button>
        </div>
      </div>

      {/* Error State */}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-800 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Examinations List (Desktop Table + Mobile Cards) */}
      {loading ? (
        <div className="py-12 flex flex-col items-center justify-center text-slate-500">
          <Loader2 className="w-7 h-7 animate-spin text-blue-700 mb-2" />
          <p className="text-sm font-semibold">Loading examinations &amp; digest telemetry...</p>
        </div>
      ) : filteredExams.length === 0 ? (
        <div className="py-12 text-center border border-dashed border-slate-300 rounded-xl text-slate-500">
          <Filter className="w-8 h-8 mx-auto mb-2 text-slate-400" />
          <p className="text-sm font-bold text-slate-700">No examinations match your current filters.</p>
        </div>
      ) : (
        <>
          {/* Desktop / Tablet Table */}
          <div className="hidden md:block border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <th className="py-3 px-3.5 w-10">Select</th>
                  <th className="py-3 px-3.5">Class / Section</th>
                  <th className="py-3 px-3.5">Examination</th>
                  <th className="py-3 px-3.5">Mode</th>
                  <th className="py-3 px-3.5">Completeness</th>
                  <th className="py-3 px-3.5">Status &amp; Validation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredExams.map((exam) => {
                  const checked = selectedIds.includes(exam.examId);
                  return (
                    <tr
                      key={exam.examId}
                      className={checked ? "bg-blue-50/50" : "bg-white hover:bg-slate-50/70"}
                    >
                      <td className="py-3 px-3.5 align-top">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!exam.canBulkPublish}
                          onChange={() => toggleExamSelection(exam.examId)}
                          aria-label={`Select Class ${exam.className} ${exam.examName}`}
                          className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="py-3 px-3.5 align-top">
                        <div className="font-bold text-slate-900">Class {exam.className}</div>
                        <div className="text-xs text-slate-500">
                          Section {exam.section} • {exam.academicYear || "-"} BS
                        </div>
                      </td>
                      <td className="py-3 px-3.5 align-top">
                        <div className="font-semibold text-slate-900">{exam.examName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Cycle: {exam.canonicalExamCycleKey}
                          {exam.preparationCycle > 1 ? ` (v${exam.preparationCycle})` : ""}
                        </div>
                      </td>
                      <td className="py-3 px-3.5 align-top">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold border ${
                            exam.workflowMode === "STANDALONE"
                              ? "bg-purple-50 text-purple-800 border-purple-200"
                              : "bg-slate-100 text-slate-700 border-slate-200"
                          }`}
                        >
                          {exam.workflowMode === "STANDALONE" ? "Standalone" : "Share Mode"}
                        </span>
                      </td>
                      <td className="py-3 px-3.5 align-top tabular-nums">
                        <div className="font-bold text-slate-800">
                          {exam.completeStudents} / {exam.totalStudents}
                        </div>
                        <div className="text-[11px] text-slate-500">students validated</div>
                      </td>
                      <td className="py-3 px-3.5 align-top">
                        <div className="flex flex-col items-start gap-1">
                          {renderStatusBadge(exam.readinessStatus)}
                          {exam.validationReason && (
                            <span className="text-xs text-slate-600 leading-snug">
                              {exam.validationReason}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked Cards (Zero Horizontal Overflow at 390px) */}
          <div className="md:hidden space-y-3">
            {filteredExams.map((exam) => {
              const checked = selectedIds.includes(exam.examId);
              return (
                <div
                  key={exam.examId}
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    checked ? "border-blue-400 bg-blue-50/40" : "border-slate-200 bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <label className="flex items-start gap-2.5 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!exam.canBulkPublish}
                        onChange={() => toggleExamSelection(exam.examId)}
                        className="mt-0.5 w-5 h-5 rounded border-slate-300 text-blue-700 disabled:opacity-35 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-slate-900 truncate">
                          Class {exam.className} ({exam.section})
                        </div>
                        <div className="text-xs text-slate-600 break-words">{exam.examName}</div>
                      </div>
                    </label>
                    <div className="shrink-0">{renderStatusBadge(exam.readinessStatus)}</div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-1 border-t border-slate-100">
                    <span>
                      {exam.workflowMode === "STANDALONE" ? "Standalone" : "Share Mode"} • {exam.academicYear || "-"} BS
                    </span>
                    <span className="font-bold text-slate-800 tabular-nums">
                      {exam.completeStudents}/{exam.totalStudents} complete
                    </span>
                  </div>
                  {exam.validationReason && (
                    <p className="text-xs text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      {exam.validationReason}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Publication Batch History */}
      {batches.length > 0 && (
        <div className="border-t border-slate-200 pt-5 space-y-3">
          <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">
            Recent Publication Batches
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {batches.slice(0, 6).map((b) => (
              <div
                key={b.publicationBatchId}
                className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/60 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-bold text-slate-700 truncate">
                    {b.publicationBatchId}
                  </span>
                  <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 shrink-0">
                    {b.status}
                  </span>
                </div>
                <p className="text-xs text-slate-600 tabular-nums">
                  {b.publishedCount} published • {b.rejectedCount} rejected • {b.totalPublishedStudents} students
                </p>
                {b.digestSummary && (
                  <p className="text-[11px] text-slate-500 tabular-nums">
                    Digests: {b.digestSummary.guardianDigestsAccepted || 0} accepted,{" "}
                    {b.digestSummary.guardianDigestsWaiting || 0} waiting
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bulk Publish Confirmation Modal */}
      {showConfirmModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bulk-confirm-title"
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-5 sm:p-6 shadow-xl space-y-4">
            <h3 id="bulk-confirm-title" className="text-lg font-black text-slate-900">
              Confirm Bulk Result Publication
            </h3>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              You are about to officially publish{" "}
              <strong className="text-slate-900">{selectedExams.length}</strong> validated examination(s).
              Results will become immediately visible on the student/parent portal, and consolidated Nepali parent email notifications will trigger automatically when all eligible children in each family are published.
            </p>
            <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
              {selectedExams.map((e) => (
                <div key={e.examId} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900">
                      Class {e.className} ({e.section}) — {e.examName}
                    </div>
                    <div className="text-slate-500">
                      {e.workflowMode === "STANDALONE" ? "Standalone" : "Share Mode"} • {e.academicYear} BS
                    </div>
                  </div>
                  <span className="font-bold text-slate-700 tabular-nums shrink-0">
                    {e.totalStudents} students
                  </span>
                </div>
              ))}
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                disabled={publishing}
                className="px-4 py-2 rounded-lg text-xs sm:text-sm font-bold border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeBulkPublish()}
                disabled={publishing}
                data-testid="confirm-bulk-publish-btn"
                className="erp-btn erp-btn-primary px-4 py-2 rounded-lg text-xs sm:text-sm font-bold justify-center"
              >
                {publishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                <span>{publishing ? "Publishing..." : "Confirm & Publish"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
