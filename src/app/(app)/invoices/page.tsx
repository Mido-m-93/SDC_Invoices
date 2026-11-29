"use client";
// src/app/invoices/page.tsx

import { useState, useEffect, useCallback } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button from "@/components/ui/Button";
import RefreshIcon from "@/components/ui/RefreshIcon";
import TrashIcon from "@/components/ui/TrashIcon";
import MonthSelector from "@/components/ui/MonthSelector";
import StatusBadge from "@/components/ui/StatusBadge";
import InvoiceDetailPanel from "@/components/invoice/InvoiceDetailPanel";
import { useLanguage } from "@/translations";
import { useNotifications } from "@/lib/notifications";
import { useCurrentUser, userColor, userInitials } from "@/lib/hooks/useCurrentUser";
import {
  fetchInvoices,
  fetchValidationResults,
  fetchFiledDocuments,
  validateInvoice,
  fileInvoice,
  markInvoicePaid,
  unmarkInvoicePaid,
  unsaveInvoice,
  uploadInvoiceExcel,
  fetchAvailableMonths,
  clearAllInvoices,
  patchSubmissionCurrency,
} from "@/lib/api/client";
import type { InvoiceValidationResult } from "@/types";
import { monthOptions, formatCurrency, formatDateParts, formatClosingMonth, localizeFormChoice, resolveInvoiceCurrency, translateIssue } from "@/lib/utils";
import type { InvoiceListItem, InvoiceSubmission, InvoiceStatusCode } from "@/types";
import clsx from "clsx";
import { useTableControls } from "@/lib/hooks/useTableControls";
import { TableFooter, SelectAllCheckbox, RowCheckbox } from "@/components/ui/TableControls";

const invoiceRowId = (item: InvoiceListItem) => item.submission.id;

const STATUS_FILTERS: Array<"ALL" | "REJECTED" | "PAID" | InvoiceStatusCode> = [
  "ALL", "READY", "REVIEW_REQUIRED", "MISSING_ATTACHMENT", "SAVED", "PAID", "REJECTED",
];

export default function InvoicesPage() {
  const { t, language } = useLanguage();
  const { notify } = useNotifications();
  const { user } = useCurrentUser();
  const [month, setMonth] = useState(monthOptions(1)[0]);
  const [availableMonths, setAvailableMonths] = useState<string[]>([]);
  const [items, setItems] = useState<InvoiceListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [validating, setValidating] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [markingPaidId, setMarkingPaidId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<InvoiceListItem | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>("ALL");
  const [error, setError] = useState<string | null>(null);
  const [sheetsWarning, setSheetsWarning] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [detectedHeaders, setDetectedHeaders] = useState<string[] | null>(null);
  const [headerMapping, setHeaderMapping] = useState<Record<string, string> | null>(null);
  const [rawPreview, setRawPreview] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const loadInvoices = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSheetsWarning(null);
    try {
      const { submissions, sheetsWarning: sw } = await fetchInvoices(month);
      if (sw) setSheetsWarning(sw);
      const ids = submissions.map((s) => s.id);

      const [validations, filedDocs] = await Promise.all([
        fetchValidationResults(ids),
        fetchFiledDocuments(ids),
      ]);

      const validationMap = Object.fromEntries(validations.map((v) => [v.submissionId, v]));
      const filedMap = Object.fromEntries(filedDocs.map((fd) => [fd.submissionId, fd]));

      setItems(
        submissions.map((s) => ({
          submission: s,
          validation: validationMap[s.id] ?? null,
          filedDocument: filedMap[s.id] ?? null,
        }))
      );
      // Keep the month dropdown's green dot in sync with what this month
      // actually loaded — the list may have just pulled new/restored rows
      // from Excel that the on-mount months fetch didn't know about.
      setAvailableMonths((prev) => {
        const has = prev.includes(month);
        if (submissions.length > 0 && !has) return [month, ...prev].sort().reverse();
        if (submissions.length === 0 && has) return prev.filter((m) => m !== month);
        return prev;
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [month]);

  // On mount: fetch available months and auto-select the most recent one with data
  useEffect(() => {
    fetchAvailableMonths().then((months) => {
      setAvailableMonths(months);
      if (months.length > 0 && !months.includes(monthOptions(1)[0])) {
        setMonth(months[0]);
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    loadInvoices();
  }, [loadInvoices]);

  const handleSync = async () => {
    setLoading(true);
    setError(null);
    setSyncWarning(null);
    // Trigger the Forms→Excel flush before reading, so new submissions appear
    // without the user having to manually open the sheet in Excel Online.
    try {
      const res = await fetch("/api/invoices/force-refresh", { method: "POST" });
      const data = await res.json() as { ok?: boolean; note?: string; error?: string };
      if (!data.ok) {
        setSyncWarning(
          "Microsoft Formsの同期に失敗しました。新しい提出が表示されない場合は、ExcelファイルをブラウザのExcel Onlineで一度開いてから再度Syncしてください。 / Could not trigger the Microsoft Forms sync. If new submissions are missing, open the Excel sheet once in Excel Online, then Sync again."
        );
      }
    } catch {
      // Non-fatal — load whatever is available
    }
    await loadInvoices();
  };

  const handleClearAll = async () => {
    setClearing(true);
    setError(null);
    try {
      await clearAllInvoices();
      setItems([]);
      setAvailableMonths([]);
      setSelectedItem(null);
      setConfirmClear(false);
      notify("info", t("invoices_clear_all"), "/invoices");
    } catch (err) {
      setError(String(err));
      notify("error", `Failed to clear invoices: ${String(err)}`, "/invoices");
    } finally {
      setClearing(false);
    }
  };

  const handleValidate = async (submission: InvoiceSubmission) => {
    setValidating(submission.id);
    setError(null);
    try {
      const allMonthSubmissions = items.map((i) => i.submission);
      const result = await validateInvoice(submission, user ?? undefined, allMonthSubmissions);
      setItems((prev) =>
        prev.map((item) =>
          item.submission.id === submission.id
            ? { ...item, validation: result }
            : item
        )
      );
      // Refresh selected panel if open
      setSelectedItem((prev) =>
        prev?.submission.id === submission.id
          ? { ...prev, validation: result }
          : prev
      );
      notify("success", `Validated invoice for ${submission.payerName}`, "/invoices");
    } catch (err) {
      setError(String(err));
      notify("error", `Validation failed for ${submission.payerName}: ${String(err)}`, "/invoices");
    } finally {
      setValidating(null);
    }
  };

  // Reverts a validated invoice back to its pre-validation state — client-side
  // only, same pattern as handleApprove, since re-running Validate simply
  // overwrites the stored result anyway. Doesn't touch an already-filed
  // document; it only clears the validation badge/issues shown here.
  const handleUndoValidate = (item: InvoiceListItem) => {
    setItems((prev) =>
      prev.map((i) => (i.submission.id === item.submission.id ? { ...i, validation: null } : i))
    );
    setSelectedItem((prev) =>
      prev?.submission.id === item.submission.id ? { ...prev, validation: null } : prev
    );
    notify("info", `Undid validation for ${item.submission.payerName}`, "/invoices");
  };

  const handleSave = async (item: InvoiceListItem) => {
    if (!item.validation) return;
    setSaving(item.submission.id);
    setError(null);
    setSavedMsg(null);
    try {
      const fd = await fileInvoice(item.validation, item.submission);
      const updated = { ...item, filedDocument: fd };
      setItems((prev) =>
        prev.map((i) => (i.submission.id === item.submission.id ? updated : i))
      );
      setSelectedItem((prev) =>
        prev?.submission.id === item.submission.id ? updated : prev
      );
      setSavedMsg(t("invoices_save_success").replace("{name}", item.submission.payerName).replace("{filename}", fd.newFilename));
      notify("success", `Filed invoice for ${item.submission.payerName} (${fd.newFilename})`, "/invoices");
    } catch (err) {
      setError(String(err));
      notify("error", `Failed to file invoice for ${item.submission.payerName}: ${String(err)}`, "/invoices");
    } finally {
      setSaving(null);
    }
  };

  const handleUndoSave = async (item: InvoiceListItem) => {
    if (!item.filedDocument || item.filedDocument.paidAt) return;
    if (!window.confirm(t("undo_save_confirm_invoice"))) return;
    setSaving(item.submission.id);
    setError(null);
    try {
      await unsaveInvoice(item.submission.id);
      const updated = { ...item, filedDocument: null };
      setItems((prev) => prev.map((i) => (i.submission.id === item.submission.id ? updated : i)));
      setSelectedItem((prev) => (prev?.submission.id === item.submission.id ? updated : prev));
      notify("info", `Undid Save for ${item.submission.payerName}`, "/invoices");
    } catch (err) {
      setError(String(err));
      notify("error", `Failed to undo Save for ${item.submission.payerName}: ${String(err)}`, "/invoices");
    } finally {
      setSaving(null);
    }
  };

  const handleUndoPaid = async (item: InvoiceListItem) => {
    if (!item.filedDocument) return;
    if (!window.confirm(t("undo_paid_confirm"))) return;
    setMarkingPaidId(item.submission.id);
    setError(null);
    try {
      await unmarkInvoicePaid(item.submission.id);
      const updated = { ...item, filedDocument: { ...item.filedDocument, paidAt: null } };
      setItems((prev) => prev.map((i) => (i.submission.id === item.submission.id ? updated : i)));
      setSelectedItem((prev) => (prev?.submission.id === item.submission.id ? updated : prev));
      notify("info", `Removed the paid mark for ${item.submission.payerName}`, "/invoices");
    } catch (err) {
      setError(String(err));
      notify("error", `Failed to undo paid for ${item.submission.payerName}: ${String(err)}`, "/invoices");
    } finally {
      setMarkingPaidId(null);
    }
  };

  const handleMarkPaid = async (item: InvoiceListItem) => {
    if (!item.filedDocument) return;
    setMarkingPaidId(item.submission.id);
    setError(null);
    try {
      const { paidAt } = await markInvoicePaid(item.submission.id);
      const updated = { ...item, filedDocument: { ...item.filedDocument, paidAt } };
      setItems((prev) =>
        prev.map((i) => (i.submission.id === item.submission.id ? updated : i))
      );
      setSelectedItem((prev) =>
        prev?.submission.id === item.submission.id ? updated : prev
      );
      notify("success", `Marked invoice for ${item.submission.payerName} as paid`, "/invoices");
    } catch (err) {
      setError(String(err));
      notify("error", `Failed to mark invoice for ${item.submission.payerName} as paid: ${String(err)}`, "/invoices");
    } finally {
      setMarkingPaidId(null);
    }
  };

  // Rule 10: human reviewer explicitly approves a REVIEW_REQUIRED invoice
  const handleApprove = (item: InvoiceListItem) => {
    if (!item.validation) return;
    const approved: InvoiceValidationResult = {
      ...item.validation,
      humanApproved: true,
      approvedBy: user ?? undefined,
    };
    const updated = { ...item, validation: approved };
    setItems((prev) =>
      prev.map((i) => (i.submission.id === item.submission.id ? updated : i))
    );
    setSelectedItem((prev) =>
      prev?.submission.id === item.submission.id ? updated : prev
    );
    notify("info", `Approved invoice for ${item.submission.payerName}`, "/invoices");
  };

  const handleReject = async (item: InvoiceListItem) => {
    if (!item.validation) return;
    // Unlike Approve (whose decision rides along whenever Save eventually
    // persists the full validation object), Reject never reaches Save — so
    // it has to persist itself immediately or the decision is lost on reload.
    setRejecting(item.submission.id);
    try {
      const res = await fetch("/api/invoices/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submissionId: item.submission.id, rejectedBy: user ?? "unknown" }),
      });
      const data = await res.json().catch(() => ({})) as { result?: InvoiceValidationResult; error?: string };
      if (!res.ok || !data.result) {
        notify("error", data.error ?? `Failed to reject invoice for ${item.submission.payerName}`, "/invoices");
        return;
      }
      const updated = { ...item, validation: data.result };
      setItems((prev) =>
        prev.map((i) => (i.submission.id === item.submission.id ? updated : i))
      );
      setSelectedItem((prev) =>
        prev?.submission.id === item.submission.id ? updated : prev
      );
      notify("info", `Rejected invoice for ${item.submission.payerName}`, "/invoices");
    } catch {
      notify("error", `Failed to reject invoice for ${item.submission.payerName}`, "/invoices");
    } finally {
      setRejecting(null);
    }
  };

  const [deletingSubmission, setDeletingSubmission] = useState<string | null>(null);

  const handleDeleteSubmission = async (item: InvoiceListItem) => {
    if (!confirm(`Delete the invoice for ${item.submission.payerName}? You can restore it from Archives.`)) return;
    setDeletingSubmission(item.submission.id);
    try {
      const res = await fetch(`/api/invoices/${item.submission.id}`, { method: "DELETE" });
      if (!res.ok) {
        notify("error", `Failed to delete invoice for ${item.submission.payerName}`, "/invoices");
        return;
      }
      setItems((prev) => prev.filter((i) => i.submission.id !== item.submission.id));
      setSelectedItem((prev) => (prev?.submission.id === item.submission.id ? null : prev));
      notify("info", `Deleted invoice for ${item.submission.payerName} — restore from Archives if needed`, "/archives");
      fetchAvailableMonths().then(setAvailableMonths).catch(() => {});
    } catch {
      notify("error", `Failed to delete invoice for ${item.submission.payerName}`, "/invoices");
    } finally {
      setDeletingSubmission(null);
    }
  };

  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = ""; // allow re-selecting same file
    setUploading(true);
    setError(null);
    setSavedMsg(null);
    setDetectedHeaders(null);
    setHeaderMapping(null);
    setRawPreview(null);
    try {
      const { submissions, snapshotMonth, detectedHeaders: headers, headerMapping: mapping, rawPreview: preview } = await uploadInvoiceExcel(file);
      setRawPreview(preview);
      if (submissions.length === 0) {
        setDetectedHeaders(headers);
        setHeaderMapping(mapping);
        setSavedMsg(null);
        setError(t("invoices_no_headers_matched"));
        notify("error", `Uploaded ${file.name} but no columns matched`, "/invoices");
      } else {
        setSavedMsg(t("invoices_loaded_msg").replace("{count}", String(submissions.length)).replace("{file}", file.name));
        notify("success", `Loaded ${submissions.length} invoice row(s) from ${file.name}`, "/invoices");
        if (snapshotMonth && snapshotMonth !== "unknown") {
          setAvailableMonths((prev) =>
            prev.includes(snapshotMonth) ? prev : [snapshotMonth, ...prev]
          );
          if (snapshotMonth !== month) {
            setMonth(snapshotMonth); // triggers useEffect → loadInvoices
          } else {
            loadInvoices(); // month unchanged — reload manually
          }
        } else {
          setItems(submissions.map((s) => ({ submission: s, validation: null, filedDocument: null })));
        }
      }
    } catch (err) {
      setError(String(err));
      notify("error", `Failed to upload ${file.name}: ${String(err)}`, "/invoices");
    } finally {
      setUploading(false);
    }
  };

  const filtered =
    filterStatus === "ALL"
      ? items
      : filterStatus === "SAVED"
      ? items.filter((i) => i.filedDocument != null)
      : filterStatus === "PAID"
      ? items.filter((i) => i.filedDocument?.paidAt != null)
      : filterStatus === "REJECTED"
      ? items.filter((i) => i.validation?.humanRejected)
      : items.filter((i) => i.validation?.statusCode === filterStatus && !(filterStatus === "READY" && i.validation?.humanRejected));

  const table = useTableControls(filtered, invoiceRowId, `${filterStatus}|${month}`);

  const tabCount = (f: string): number => {
    if (f === "ALL") return items.length;
    if (f === "SAVED") return items.filter((i) => i.filedDocument != null).length;
    if (f === "MISSING_ATTACHMENT") return items.filter((i) =>
      i.validation?.statusCode === "MISSING_ATTACHMENT" || (!i.validation && !i.submission.invoiceAttachment)
    ).length;
    if (f === "PAID") return items.filter((i) => i.filedDocument?.paidAt != null).length;
    if (f === "REJECTED") return items.filter((i) => i.validation?.humanRejected).length;
    return items.filter((i) => i.validation?.statusCode === f && !(f === "READY" && i.validation?.humanRejected)).length;
  };

  return (
    <>
      <div>
        <PageHeader
          title={t("invoice_list_title")}
          actions={
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <MonthSelector value={month} onChange={setMonth} availableMonths={availableMonths} />
              <Button variant="danger-light" onClick={() => setConfirmClear(true)} icon={<TrashIcon />}>
                {t("invoices_clear_all")}
              </Button>
              {/* Excel file upload (workaround while waiting for Graph API approval) */}
              <label className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm font-medium cursor-pointer transition-all select-none
                ${uploading
                  ? "border-stone-200 text-stone-300 bg-stone-50 cursor-not-allowed"
                  : "border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100"}`}
              >
                <UploadIcon />
                {uploading ? t("btn_reading") : t("btn_upload_excel")}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  disabled={uploading}
                  onChange={handleExcelUpload}
                />
              </label>
              <Button
                variant="secondary"
                size="md"
                loading={loading}
                onClick={handleSync}
                icon={<RefreshIcon />}
              >
                {t("invoices_sync_button")}
              </Button>
            </div>
          }
        />

        {/* Error banner */}
        {error && (
          <div className="mb-5 bg-red-50 border border-red-200 rounded-xl px-5 py-4 text-sm text-red-700 font-mono">
            {error}
          </div>
        )}

        {/* Sheets sync warning — non-blocking: stored data still shows */}
        {sheetsWarning && (
          <div className="mb-5 bg-amber-50 border border-amber-200 rounded-xl px-5 py-4 text-sm text-amber-800 flex items-start justify-between gap-4">
            <div>
              <span className="font-semibold">{t("invoices_sync_failed_banner")}</span>
              <span className="text-amber-700 font-mono text-xs block mt-1 break-all">{sheetsWarning}</span>
            </div>
            <button onClick={() => setSheetsWarning(null)} className="text-amber-400 hover:text-amber-600 text-lg leading-none shrink-0">×</button>
          </div>
        )}

        {/* Force-refresh sync warning */}
        {syncWarning && (
          <div className="mb-5 bg-amber-50 border border-amber-200 rounded-xl px-5 py-4 text-sm text-amber-800 flex items-start justify-between gap-4">
            <span>{syncWarning}</span>
            <button onClick={() => setSyncWarning(null)} className="text-amber-400 hover:text-amber-600 text-lg leading-none shrink-0">×</button>
          </div>
        )}

        {/* Detected headers debug panel */}
        {detectedHeaders && detectedHeaders.length > 0 && (
          <div className="mb-5 bg-amber-50 border border-amber-200 rounded-xl px-5 py-4 text-xs text-amber-800">
            <p className="font-semibold mb-2">{t("col_mapping_title")} ({detectedHeaders.length}):</p>
            <div className="flex flex-wrap gap-1.5">
              {detectedHeaders.map((h) => {
                const mapped = headerMapping?.[h] ?? t("unmapped");
                const isUnmapped = !headerMapping?.[h];
                return (
                  <span key={h} className={`font-mono px-2 py-0.5 rounded border ${isUnmapped ? "bg-white border-amber-200 text-amber-600" : "bg-emerald-50 border-emerald-200 text-emerald-700"}`}>
                    {h} → <strong>{mapped}</strong>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Success banner */}
        {savedMsg && (
          <div className="mb-5 bg-emerald-50 border border-emerald-200 rounded-xl px-5 py-4 text-sm text-emerald-700 flex items-center justify-between">
            <span>{savedMsg}</span>
            <button onClick={() => setSavedMsg(null)} className="text-emerald-400 hover:text-emerald-600 text-lg leading-none">×</button>
          </div>
        )}

        {/* Filter tabs */}
        <div className="flex gap-1.5 mb-5 flex-wrap">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f}
              onClick={() => setFilterStatus(f)}
              className={clsx(
                "text-xs px-3 py-1.5 rounded-full border font-medium transition-all",
                filterStatus === f
                  ? "bg-[#1a1a2e] text-white border-[#1a1a2e]"
                  : "bg-white text-stone-500 border-stone-200 hover:border-stone-300"
              )}
            >
              {t(f === "ALL" ? "total_rows" : `status_${f}` as Parameters<typeof t>[0])}
              <span className={clsx(
                "ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold",
                filterStatus === f ? "bg-white/20 text-white" : "bg-stone-100 text-stone-500"
              )}>
                {tabCount(f)}
              </span>
            </button>
          ))}
        </div>

        {/* Table */}
        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center h-48 text-stone-400 text-sm">
            {t("loading")}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex items-center justify-center h-48 text-stone-400 text-sm">
            {t("no_data")}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-stone-200">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-stone-100 bg-stone-50">
                    <th className="pl-4 py-3 w-8"><SelectAllCheckbox controls={table} /></th>
                    <Th>{t("col_name")}</Th>
                    <Th>{t("col_submitted_at")}</Th>
                    <Th>{t("col_which_month")}</Th>
                    <Th>{t("col_invoice_category")}</Th>
                    <Th>{t("col_invoice_amount")}</Th>
                    <Th>{t("col_attachment")}</Th>
                    <Th>{t("col_status")}</Th>
                    <Th>{t("col_issues")}</Th>
                    <Th>{t("col_actions")}</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-50">
                  {table.rows.map((item) => {
                    const { submission: s, validation: v } = item;
                    const isValidating = validating === s.id;
                    return (
                      <tr key={s.id} className="hover:bg-stone-50/70 transition-colors">
                        <td className="pl-4 py-3 w-8">
                          <RowCheckbox checked={table.isSelected(item)} onChange={() => table.toggle(item)} />
                        </td>
                        {/* Name */}
                        <td className="px-4 py-3 font-medium text-stone-900 whitespace-nowrap">
                          {s.payerName}
                        </td>

                        {/* Submitted at */}
                        <td className="px-4 py-3 whitespace-nowrap">
                          {s.submittedAt ? (() => {
                            const { date, time } = formatDateParts(s.submittedAt, language);
                            return (
                              <div>
                                <div className="text-stone-700 text-xs font-medium">{date}</div>
                                <div className="text-stone-400 text-xs">{time}</div>
                              </div>
                            );
                          })() : <span className="text-stone-300">—</span>}
                        </td>

                        {/* Month */}
                        <td className="px-4 py-3 text-stone-500 whitespace-nowrap text-xs">
                          {formatClosingMonth(s.closingMonth, language) || <span className="text-stone-300">—</span>}
                        </td>

                        {/* Invoice Category */}
                        <td className="px-4 py-3 text-stone-500 text-xs whitespace-nowrap">
                          {localizeFormChoice(s.projectType, language) || <span className="text-stone-300">—</span>}
                        </td>

                        {/* Amount */}
                        <td className="px-4 py-3 text-stone-700 font-mono text-xs whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {formatCurrency(s.claimedAmountTaxIncluded, resolveInvoiceCurrency(s, v))}
                            <select
                              value={resolveInvoiceCurrency(s, v)}
                              onChange={async (e) => {
                                const cur = e.target.value;
                                await patchSubmissionCurrency(s.id, month, cur);
                                setItems((prev) => prev.map((it) =>
                                  it.submission.id === s.id
                                    ? { ...it, submission: { ...it.submission, currency: cur } }
                                    : it
                                ));
                              }}
                              className="text-[10px] border border-stone-200 rounded px-1 py-0.5 bg-white text-stone-500 cursor-pointer hover:border-stone-400"
                              title={t("invoices_change_currency")}
                            >
                              {["JPY", "USD", "EUR", "GBP", "SGD", "AUD", "CNY", "KRW"].map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                          </div>
                        </td>

                        {/* Attachment */}
                        <td className="px-4 py-3 max-w-[160px]">
                          {s.invoiceAttachment ? (
                            /^https?:\/\//i.test(s.invoiceAttachment) ? (
                              <a href={`/api/files/sharepoint-download?url=${encodeURIComponent(s.invoiceAttachment)}&filename=${encodeURIComponent(`invoice_${s.payerName || s.id}.pdf`)}&inline=1`} target="_blank" rel="noopener noreferrer"
                                className="text-[#2d6a4f] hover:underline text-xs truncate block">
                                {t("action_open_link")} ↗
                              </a>
                            ) : (
                              <span className="text-xs text-stone-600 font-mono truncate block" title={s.invoiceAttachment}>
                                📎 {s.invoiceAttachment}
                              </span>
                            )
                          ) : (
                            <span className="text-xs text-red-400">✗ {t("no_file")}</span>
                          )}
                        </td>

                        {/* Status */}
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {v ? (
                              <StatusBadge code={v.statusCode} size="sm" />
                            ) : (
                              <span className="text-xs text-stone-300">—</span>
                            )}
                            {v?.validatedBy && (
                              <span
                                title={t("invoices_validated_by").replace("{name}", v.validatedBy)}
                                className="flex h-4 w-4 items-center justify-center rounded-full text-[8px] font-bold text-white"
                                style={{ backgroundColor: userColor(v.validatedBy) }}
                              >
                                {userInitials(v.validatedBy)}
                              </span>
                            )}
                          </div>
                          {item.filedDocument?.paidAt && (
                            <div className="mt-1 text-xs text-stone-400">
                              {t("paid_on").replace("{date}", item.filedDocument.paidAt.slice(0, 10))}
                            </div>
                          )}
                        </td>

                        {/* Issues */}
                        <td className="px-4 py-3 max-w-[200px]">
                          {v && v.issues.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {v.issues.slice(0, 2).map((issue) => (
                                <span
                                  key={issue}
                                  className="text-[10px] font-mono bg-red-50 text-red-600 px-1.5 py-0.5 rounded"
                                >
                                  {translateIssue(issue, language)}
                                </span>
                              ))}
                              {v.issues.length > 2 && (
                                <span className="text-[10px] text-stone-400">
                                  +{v.issues.length - 2}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-stone-300">{t("no_issues")}</span>
                          )}
                        </td>

                        {/* Actions */}
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setSelectedItem(item)}
                            >
                              {t("action_view")}
                            </Button>
                            {!v && (
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={isValidating}
                                onClick={() => handleValidate(s)}
                              >
                                {t("action_validate")}
                              </Button>
                            )}
                            {v && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleUndoValidate(item)}
                              >
                                {t("action_undo_validate")}
                              </Button>
                            )}
                            {v?.statusCode === "REVIEW_REQUIRED" && !v.humanApproved && !v.humanRejected && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleApprove(item)}
                                title={t("invoices_approve_tooltip")}
                              >
                                ✓ {t("action_approve")}
                              </Button>
                            )}
                            {(v?.statusCode === "REVIEW_REQUIRED" || v?.statusCode === "READY") && !v.humanApproved && !v.humanRejected && !item.filedDocument && (
                              <Button
                                variant="ghost"
                                size="sm"
                                loading={rejecting === s.id}
                                onClick={() => handleReject(item)}
                                title={t("invoices_reject_tooltip")}
                              >
                                ✕ {t("action_reject")}
                              </Button>
                            )}
                            {v?.humanRejected && (
                              <span className="text-xs text-red-600 font-medium">✕ {t("action_rejected")}</span>
                            )}
                            {(v?.statusCode === "READY" || v?.humanApproved) && !v?.humanRejected && !item.filedDocument && (
                              <Button
                                variant="primary"
                                size="sm"
                                loading={saving === s.id}
                                onClick={() => handleSave(item)}
                              >
                                {t("action_save")}
                              </Button>
                            )}
                            {item.filedDocument && !item.filedDocument.paidAt && (
                              <Button
                                variant="primary"
                                size="sm"
                                loading={markingPaidId === s.id}
                                onClick={() => handleMarkPaid(item)}
                              >
                                {t("status_PAID")}
                              </Button>
                            )}
                            {item.filedDocument && !item.filedDocument.paidAt && (
                              <>
                                <span className="text-xs text-emerald-600 font-medium">✓ {t("saved")}</span>
                                <Button variant="ghost" size="sm" loading={saving === s.id} onClick={() => handleUndoSave(item)}>
                                  {t("action_undo_save")}
                                </Button>
                              </>
                            )}
                            {item.filedDocument?.paidAt && (
                              <>
                                <span className="text-xs text-emerald-600 font-medium">✓ {t("status_PAID")}</span>
                                <Button variant="ghost" size="sm" loading={markingPaidId === s.id} onClick={() => handleUndoPaid(item)}>
                                  {t("action_undo_paid")}
                                </Button>
                              </>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={deletingSubmission === s.id}
                              onClick={() => handleDeleteSubmission(item)}
                            >
                              Delete
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <TableFooter controls={table}>
              <p className="text-xs text-stone-400">
                {filtered.length} / {items.length} {t("items_shown")}
              </p>
            </TableFooter>
          </div>
        )}
      </div>

      {selectedItem && (
        <InvoiceDetailPanel
          item={selectedItem}
          onClose={() => setSelectedItem(null)}
        />
      )}

      {/* Clear All confirmation modal */}
      {confirmClear && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="mb-2 text-base font-semibold text-stone-900">{t("invoices_clear_all_confirm_title")}</h2>
            <p className="mb-6 text-sm text-stone-500">
              {t("invoices_clear_all_confirm_body")}
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setConfirmClear(false)}
                disabled={clearing}
                className="rounded-lg border border-stone-200 px-4 py-2 text-sm font-medium text-stone-600 hover:bg-stone-50 disabled:opacity-50"
              >
                {t("cancel")}
              </button>
              <button
                onClick={handleClearAll}
                disabled={clearing}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {clearing ? t("invoices_clear_all_deleting") : t("invoices_clear_all_confirm_action")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-4 py-3 text-left text-[10px] font-semibold text-stone-400 uppercase tracking-wider whitespace-nowrap">
      {children}
    </th>
  );
}

function UploadIcon() {
  return <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>;
}
