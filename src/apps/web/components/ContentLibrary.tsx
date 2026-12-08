import React, { useEffect, useMemo, useState } from "react";
import { useAuth } from "../contexts/AuthContext.js";

type ViewMode = "grid" | "list";

// Matches server payload from `/api/content` list endpoint.
interface ListItem {
  id: string;
  name: string;
  type: string;
  preview: string;
  savedAt: string;
}

// Matches server payload from `/api/content/:id` single-item endpoint.
interface FullItem extends ListItem {
  content: string;
  notes: string | null;
}

const CSRF_HEADERS = { "X-NXFLO-CSRF": "1" };

// Backend types come in as snake_case enum values. Uppercase + space for UI.
const TYPE_LABELS: Record<string, string> = {
  ad_copy: "AD COPY",
  email: "EMAIL",
  email_sequence: "EMAIL SEQUENCE",
  social: "SOCIAL",
  landing_page: "LANDING PAGE",
  brief: "BRIEF",
  sms: "SMS",
  google_ads: "GOOGLE ADS",
  content_calendar: "CONTENT CALENDAR",
  geo_snapshot: "GEO SNAPSHOT",
  other: "OTHER",
};

function formatType(t: string): string {
  return TYPE_LABELS[t] ?? t.toUpperCase().replace(/_/g, " ");
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).toUpperCase();
  } catch {
    return iso;
  }
}

// Strip markdown frontmatter and collapse whitespace for list-card preview.
function cleanPreview(raw: string): string {
  const noFm = raw.replace(/^---\n[\s\S]*?\n---\n+/, "");
  return noFm.replace(/\s+/g, " ").trim().slice(0, 150);
}

function downloadItemAsMarkdown(item: FullItem): void {
  const header = [
    "---",
    `name: ${item.name}`,
    `type: ${item.type}`,
    `savedAt: ${item.savedAt}`,
    "---",
    "",
    item.notes ? `> ${item.notes}\n` : "",
    item.content,
  ]
    .filter((l) => l !== null)
    .join("\n");
  const blob = new Blob([header], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${item.name.replace(/[^a-z0-9-_]+/gi, "_").slice(0, 80) || item.id}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ContentLibrary() {
  const { session, isLoading: authLoading } = useAuth();
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [items, setItems] = useState<ListItem[] | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<FullItem | null>(null);
  const [expandedLoading, setExpandedLoading] = useState<boolean>(false);
  const [expandedError, setExpandedError] = useState<string | null>(null);

  const [editing, setEditing] = useState<boolean>(false);
  const [editDraft, setEditDraft] = useState<{ name: string; notes: string }>({ name: "", notes: "" });
  const [saving, setSaving] = useState<boolean>(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);

  // Initial list fetch.
  useEffect(() => {
    if (authLoading) return;
    if (!session) { setLoading(false); return; }
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch("/api/content", {
          credentials: "include",
          headers: CSRF_HEADERS,
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { items: ListItem[] };
        setItems(data.items);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setError((err as Error).message || "Failed to load library.");
        }
      } finally {
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [authLoading, session]);

  // Detail fetch when a row expands.
  useEffect(() => {
    if (!expandedId) { setExpanded(null); setExpandedError(null); return; }
    const controller = new AbortController();
    setExpandedLoading(true);
    setExpandedError(null);
    (async () => {
      try {
        const res = await fetch(`/api/content/${encodeURIComponent(expandedId)}`, {
          credentials: "include",
          headers: CSRF_HEADERS,
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { item: FullItem };
        setExpanded(data.item);
        setEditDraft({ name: data.item.name, notes: data.item.notes ?? "" });
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setExpandedError((err as Error).message || "Failed to load item.");
        }
      } finally {
        setExpandedLoading(false);
      }
    })();
    return () => controller.abort();
  }, [expandedId]);

  const toggleExpanded = (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      setEditing(false);
      setConfirmDeleteId(null);
    } else {
      setExpandedId(id);
      setEditing(false);
      setConfirmDeleteId(null);
    }
  };

  const saveEdit = async () => {
    if (!expanded) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/content/${encodeURIComponent(expanded.id)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { ...CSRF_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ name: editDraft.name, notes: editDraft.notes }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { item: FullItem };
      setExpanded(data.item);
      setItems((prev) => prev?.map((it) => (it.id === data.item.id ? { ...it, name: data.item.name } : it)) ?? prev);
      setEditing(false);
    } catch (err) {
      setExpandedError((err as Error).message || "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  const deleteItem = async () => {
    if (!expanded) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/content/${encodeURIComponent(expanded.id)}`, {
        method: "DELETE",
        credentials: "include",
        headers: CSRF_HEADERS,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const deletedId = expanded.id;
      setItems((prev) => prev?.filter((it) => it.id !== deletedId) ?? null);
      setExpandedId(null);
      setExpanded(null);
      setConfirmDeleteId(null);
      setEditing(false);
    } catch (err) {
      setExpandedError((err as Error).message || "Delete failed.");
    } finally {
      setDeleting(false);
    }
  };

  const previewFor = useMemo(() => (it: ListItem) => cleanPreview(it.preview), []);

  return (
    <div className="flex-1 overflow-y-auto" style={{ backgroundColor: "transparent" }}>
      <div className="max-w-7xl mx-auto p-6">
        <div className="flex items-center justify-between mb-8">
          <div>
            <p style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "10px", color: "rgba(255, 255, 255, 0.2)", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "8px" }}>
              CONTENT
            </p>
            <h1 style={{ fontSize: "32px", fontWeight: "bold", color: "#e8e8ed", letterSpacing: "-0.03em" }}>
              Library
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setViewMode("grid")}
              className="w-10 h-10 flex items-center justify-center border"
              style={{
                backgroundColor: viewMode === "grid" ? "#111118" : "transparent",
                borderColor: "rgba(255, 255, 255, 0.06)",
                color: viewMode === "grid" ? "#e8e8ed" : "rgba(255, 255, 255, 0.3)",
                cursor: "pointer",
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: "20px" }}>grid_view</span>
            </button>
            <button
              onClick={() => setViewMode("list")}
              className="w-10 h-10 flex items-center justify-center border"
              style={{
                backgroundColor: viewMode === "list" ? "#111118" : "transparent",
                borderColor: "rgba(255, 255, 255, 0.06)",
                color: viewMode === "list" ? "#e8e8ed" : "rgba(255, 255, 255, 0.3)",
                cursor: "pointer",
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: "20px" }}>view_list</span>
            </button>
          </div>
        </div>

        {loading && <p style={{ color: "rgba(255,255,255,0.4)" }}>Loading…</p>}
        {!loading && error && <p style={{ color: "#ef4444" }}>{error}</p>}
        {!loading && !error && items && items.length === 0 && (
          <p style={{ color: "rgba(255,255,255,0.4)" }}>No saved items yet. When a skill or tool saves a campaign, ad, email, brief, or other asset it'll show up here.</p>
        )}

        {!loading && !error && items && items.length > 0 && viewMode === "grid" && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {items.map((item) => {
              const isExpanded = expandedId === item.id;
              return (
                <div key={item.id}>
                  <div
                    onClick={() => toggleExpanded(item.id)}
                    className="border p-4 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: isExpanded ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.04)",
                      backdropFilter: "blur(8px)",
                      borderColor: isExpanded ? "rgba(255,255,255,0.22)" : "rgba(255, 255, 255, 0.10)",
                    }}
                  >
                    <p className="mb-3" style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "9px", color: "#d9dde5", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                      {formatType(item.type)}
                    </p>
                    <h3 className="mb-2" style={{ fontSize: "15px", fontWeight: "bold", color: "#e8e8ed" }}>
                      {item.name}
                    </h3>
                    <p className="mb-4 line-clamp-2" style={{ fontSize: "12px", color: "rgba(255, 255, 255, 0.25)", lineHeight: "1.5" }}>
                      {previewFor(item)}
                    </p>
                    <div className="flex items-center justify-between">
                      <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "9px", color: "rgba(255, 255, 255, 0.1)", textTransform: "uppercase" }}>
                        {formatDate(item.savedAt)}
                      </span>
                    </div>
                  </div>
                  {isExpanded && (
                    <ExpandedPanel
                      expanded={expanded}
                      expandedLoading={expandedLoading}
                      expandedError={expandedError}
                      editing={editing}
                      editDraft={editDraft}
                      setEditDraft={setEditDraft}
                      setEditing={setEditing}
                      saving={saving}
                      saveEdit={saveEdit}
                      confirmDeleteId={confirmDeleteId}
                      setConfirmDeleteId={setConfirmDeleteId}
                      deleting={deleting}
                      deleteItem={deleteItem}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!loading && !error && items && items.length > 0 && viewMode === "list" && (
          <div className="border" style={{ borderColor: "rgba(255, 255, 255, 0.06)" }}>
            <div className="grid grid-cols-12 gap-4 px-4 py-3 border-b" style={{ backgroundColor: "rgba(255,255,255,0.04)", backdropFilter: "blur(8px)", borderColor: "rgba(255, 255, 255, 0.10)" }}>
              <div className="col-span-5">
                <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "10px", color: "rgba(255, 255, 255, 0.2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>NAME</span>
              </div>
              <div className="col-span-3">
                <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "10px", color: "rgba(255, 255, 255, 0.2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>TYPE</span>
              </div>
              <div className="col-span-3">
                <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "10px", color: "rgba(255, 255, 255, 0.2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>DATE</span>
              </div>
              <div className="col-span-1" />
            </div>
            {items.map((item) => {
              const isExpanded = expandedId === item.id;
              return (
                <div key={item.id}>
                  <div
                    onClick={() => toggleExpanded(item.id)}
                    className="grid grid-cols-12 gap-4 px-4 py-3 border-b cursor-pointer transition-colors"
                    style={{
                      borderColor: "rgba(255, 255, 255, 0.06)",
                      backgroundColor: isExpanded ? "rgba(255,255,255,0.06)" : "transparent",
                    }}
                  >
                    <div className="col-span-5"><span style={{ fontSize: "13px", color: "#e8e8ed" }}>{item.name}</span></div>
                    <div className="col-span-3"><span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: "9px", color: "#d9dde5", textTransform: "uppercase" }}>{formatType(item.type)}</span></div>
                    <div className="col-span-3"><span style={{ fontSize: "12px", color: "rgba(255, 255, 255, 0.35)" }}>{formatDate(item.savedAt)}</span></div>
                    <div className="col-span-1 flex items-center justify-end">
                      <span className="material-symbols-outlined" style={{ fontSize: "18px", color: "rgba(255,255,255,0.3)" }}>
                        {isExpanded ? "expand_less" : "expand_more"}
                      </span>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="border-b" style={{ borderColor: "rgba(255, 255, 255, 0.06)" }}>
                      <ExpandedPanel
                        expanded={expanded}
                        expandedLoading={expandedLoading}
                        expandedError={expandedError}
                        editing={editing}
                        editDraft={editDraft}
                        setEditDraft={setEditDraft}
                        setEditing={setEditing}
                        saving={saving}
                        saveEdit={saveEdit}
                        confirmDeleteId={confirmDeleteId}
                        setConfirmDeleteId={setConfirmDeleteId}
                        deleting={deleting}
                        deleteItem={deleteItem}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

interface ExpandedPanelProps {
  expanded: FullItem | null;
  expandedLoading: boolean;
  expandedError: string | null;
  editing: boolean;
  editDraft: { name: string; notes: string };
  setEditDraft: (d: { name: string; notes: string }) => void;
  setEditing: (v: boolean) => void;
  saving: boolean;
  saveEdit: () => void;
  confirmDeleteId: string | null;
  setConfirmDeleteId: (v: string | null) => void;
  deleting: boolean;
  deleteItem: () => void;
}

function ExpandedPanel(props: ExpandedPanelProps): React.ReactElement {
  const {
    expanded,
    expandedLoading,
    expandedError,
    editing,
    editDraft,
    setEditDraft,
    setEditing,
    saving,
    saveEdit,
    confirmDeleteId,
    setConfirmDeleteId,
    deleting,
    deleteItem,
  } = props;

  return (
    <div
      className="p-4 border"
      style={{ backgroundColor: "#070709", borderColor: "rgba(255,255,255,0.22)", borderTop: "none" }}
    >
      {expandedLoading && <p style={{ color: "rgba(255,255,255,0.4)", fontSize: "12px" }}>Loading…</p>}
      {expandedError && <p style={{ color: "#ef4444", fontSize: "12px" }}>{expandedError}</p>}
      {expanded && (
        <>
          {editing ? (
            <div className="mb-4 flex flex-col gap-2">
              <input
                type="text"
                value={editDraft.name}
                onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                className="px-3 py-2 border"
                style={{ backgroundColor: "rgba(255,255,255,0.06)", borderColor: "rgba(255,255,255,0.12)", color: "#e8e8ed", fontSize: "14px" }}
                placeholder="Name"
              />
              <textarea
                value={editDraft.notes}
                onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                className="px-3 py-2 border resize-y"
                style={{ backgroundColor: "rgba(255,255,255,0.06)", borderColor: "rgba(255,255,255,0.12)", color: "#e8e8ed", fontSize: "13px", minHeight: "60px" }}
                placeholder="Notes (optional)"
              />
            </div>
          ) : (
            <>
              {expanded.notes && (
                <p className="mb-3" style={{ fontSize: "12px", color: "rgba(255,255,255,0.5)", fontStyle: "italic", borderLeft: "2px solid rgba(255,255,255,0.22)", paddingLeft: "8px" }}>
                  {expanded.notes}
                </p>
              )}
              <pre
                style={{
                  fontSize: "12px",
                  color: "#d0d0d8",
                  backgroundColor: "rgba(0,0,0,0.35)",
                  padding: "12px",
                  border: "1px solid rgba(255,255,255,0.10)",
                  maxHeight: "500px",
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  lineHeight: "1.5",
                }}
              >
                {expanded.content}
              </pre>
            </>
          )}

          <div className="flex items-center gap-2 mt-3">
            {!editing && (
              <>
                <button
                  onClick={() => setEditing(true)}
                  className="px-3 py-1.5 border text-xs"
                  style={{ backgroundColor: "transparent", borderColor: "rgba(255,255,255,0.1)", color: "#e8e8ed", cursor: "pointer" }}
                >
                  Edit name / notes
                </button>
                <button
                  onClick={() => downloadItemAsMarkdown(expanded)}
                  className="px-3 py-1.5 border text-xs"
                  style={{ backgroundColor: "transparent", borderColor: "rgba(255,255,255,0.1)", color: "#e8e8ed", cursor: "pointer" }}
                >
                  Download .md
                </button>
                {confirmDeleteId === expanded.id ? (
                  <>
                    <button
                      onClick={deleteItem}
                      disabled={deleting}
                      className="px-3 py-1.5 border text-xs"
                      style={{ backgroundColor: "#ef4444", borderColor: "#ef4444", color: "#fff", cursor: deleting ? "wait" : "pointer" }}
                    >
                      {deleting ? "Deleting…" : "Confirm delete"}
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(null)}
                      disabled={deleting}
                      className="px-3 py-1.5 border text-xs"
                      style={{ backgroundColor: "transparent", borderColor: "rgba(255,255,255,0.1)", color: "rgba(255,255,255,0.5)", cursor: "pointer" }}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => setConfirmDeleteId(expanded.id)}
                    className="px-3 py-1.5 border text-xs ml-auto"
                    style={{ backgroundColor: "transparent", borderColor: "rgba(239, 68, 68, 0.3)", color: "#ef4444", cursor: "pointer" }}
                  >
                    Delete
                  </button>
                )}
              </>
            )}
            {editing && (
              <>
                <button
                  onClick={saveEdit}
                  disabled={saving || !editDraft.name.trim()}
                  className="px-3 py-1.5 border text-xs"
                  style={{ backgroundColor: "rgba(255,255,255,0.14)", borderColor: "rgba(255,255,255,0.22)", color: "#fff", cursor: saving ? "wait" : "pointer", opacity: !editDraft.name.trim() ? 0.4 : 1 }}
                >
                  {saving ? "Saving…" : "Save"}
                </button>
                <button
                  onClick={() => setEditing(false)}
                  disabled={saving}
                  className="px-3 py-1.5 border text-xs"
                  style={{ backgroundColor: "transparent", borderColor: "rgba(255,255,255,0.1)", color: "rgba(255,255,255,0.5)", cursor: "pointer" }}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
