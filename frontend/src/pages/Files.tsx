import { useEffect, useRef, useState, type FormEvent } from "react";
import { EditorView, basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { sql } from "@codemirror/lang-sql";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { api } from "../api";
import { bytes, Notice, IconButton } from "../components";
import { Icon } from "../Icon";
import { Link } from "react-router-dom";
import { useLocale } from "../context";
function Editor({
  name,
  text,
  onChange,
}: {
  name: string;
  text: string;
  onChange: (text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    change = useRef(onChange);
  const instance = useRef<EditorView | null>(null);
  change.current = onChange;
  useEffect(() => {
    const ext = name.split(".").pop(),
      language =
        ext === "py"
          ? python()
          : ["js", "jsx", "ts", "tsx"].includes(ext || "")
            ? javascript({
                typescript: ext === "ts" || ext === "tsx",
                jsx: true,
              })
            : ext === "html"
              ? html()
              : ext === "css"
                ? css()
                : ext === "json"
                  ? json()
                  : ext === "md"
                    ? markdown()
                    : ext === "sql"
                      ? sql()
                      : ext === "sh"
                        ? StreamLanguage.define(shell)
                        : [];
    const editor = new EditorView({
      parent: host.current!,
      doc: text,
      extensions: [
        basicSetup,
        language,
        EditorView.lineWrapping,
        EditorView.theme({
          "&": { backgroundColor: "var(--input)", color: "inherit" },
          ".cm-gutters": {
            backgroundColor: "var(--panel)",
            color: "var(--muted)",
            borderColor: "var(--border)",
          },
          ".cm-content": { fontFamily: "Consolas, monospace" },
          ".cm-scroller": { minHeight: "300px", maxHeight: "60vh" },
          ".cm-activeLine": { backgroundColor: "rgba(var(--accent-rgb), .04)" },
          ".cm-activeLineGutter": {
            backgroundColor: "rgba(var(--accent-rgb), .08)",
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) change.current(update.state.doc.toString());
        }),
      ],
    });
    instance.current = editor;
    return () => {
      instance.current = null;
      editor.destroy();
    };
  }, [name]);
  useEffect(() => {
    const editor = instance.current;
    if (editor && editor.state.doc.toString() !== text)
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: text },
      });
  }, [text]);
  return <div className="code-editor" ref={host} />;
}
export default function Files({ projectId }: { projectId: string }) {
  const { t, language } = useLocale();
  const root = "project:" + projectId;
  const [path, setPath] = useState(""),
    [entries, setEntries] = useState<any[]>([]);
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [file, setFile] = useState<{ name: string; text: string } | null>(null),
    [dirty, setDirty] = useState(false),
    [searchTerm, setSearchTerm] = useState(""),
    [searchResults, setSearchResults] = useState<any[]>([]),
    [searchLimited, setSearchLimited] = useState(false),
    [searchDone, setSearchDone] = useState(false),
    [selected, setSelected] = useState<string[]>([]);
  const query = (name = path) =>
    new URLSearchParams({ root, path: name }).toString();
  const [image, setImage] = useState("");
  const load = async () => setEntries(await api("/files?" + query()));
  useEffect(() => {
    setImage("");
    setSearchResults([]);
    setSearchDone(false);
    setSelected([]);
    load().catch((e) => setError(e.message));
  }, [root, path]);
  useEffect(() => {
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const leave = () => !dirty || window.confirm(t("discardChanges"));
  const full = (name: string) => [path, name].filter(Boolean).join("/");
  const toggleSelected = (name: string) =>
    setSelected((current) =>
      current.includes(name)
        ? current.filter((entry) => entry !== name)
        : [...current, name],
    );
  const deleteSelected = () => {
    if (!selected.length || !window.confirm(t("deleteSelectedConfirm"))) return;
    void act(async () => {
      const failures: string[] = [];
      for (const name of selected) {
        try {
          await api("/files/action", "POST", {
            root,
            path: name,
            action: "delete",
            confirm: true,
          });
        } catch {
          failures.push(name);
        }
      }
      await load();
      setSelected(failures);
      if (failures.length) setError("bulkDeletePartial");
      else setMessage("bulkDeleteComplete");
    });
  };
  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!searchTerm.trim()) {
      setSearchResults([]);
      setSearchDone(false);
      return;
    }
    await act(async () => {
      const result = await api(
        "/files/search?" +
          new URLSearchParams({ root, path, term: searchTerm.trim() }),
      );
      setSearchResults(result.results);
      setSearchLimited(result.limited || result.skipped > 0);
      setSearchDone(true);
    });
  };
  return (
    <>
      <header className="page-header">
        <div>
          <h2>{t("files")}</h2>
          <p>{t("filesHint")}</p>
        </div>
      </header>
      <Notice error={error} message={message} />
      <section className="panel">
        <div className="file-toolbar">
          <button
            disabled={!path || busy}
            onClick={() => {
              if (leave()) {
                setPath(path.split("/").slice(0, -1).join("/"));
                setFile(null);
                setDirty(false);
              }
            }}
          >
            ↑ {t("parentDirectory")}
          </button>
          <code className="path">/{path}</code>
          <IconButton
            icon="restart"
            label={t("refresh")}
            disabled={busy}
            onClick={() => void act(load)}
          />
        </div>
        <form className="file-search" onSubmit={(event) => void search(event)}>
          <input
            aria-label={t("searchFiles")}
            placeholder={t("searchFiles")}
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
          />
          <IconButton
            icon="search"
            label={t("search")}
            type="submit"
            disabled={busy || !searchTerm.trim()}
          />
          {searchDone && (
            <button type="button" onClick={() => setSearchDone(false)}>
              {t("clear")}
            </button>
          )}
        </form>
        {searchDone && (
          <div className="file-search-results" aria-label={t("searchFiles")}>
            {searchResults.map((item) => (
              <button
                type="button"
                key={item.path}
                onClick={() => {
                  if (!leave()) return;
                  void act(async () => {
                    if (item.directory) {
                      setPath(item.path);
                      setFile(null);
                      setDirty(false);
                    } else if (/\.(png|jpe?g|gif|webp)$/i.test(item.name)) {
                      setPath(item.path.split("/").slice(0, -1).join("/"));
                      setFile(null);
                      setImage(item.path);
                      setDirty(false);
                    } else {
                      const result = await api(
                        "/files/content?" + query(item.path),
                      );
                      setPath(item.path.split("/").slice(0, -1).join("/"));
                      setFile({ name: item.path, text: result.text });
                      setDirty(false);
                    }
                    setSearchResults([]);
                    setSearchDone(false);
                  });
                }}
              >
                <Icon name={item.directory ? "projects" : "files"} />
                <span>{item.path}</span>
                <small>
                  {item.directory ? t("directory") : bytes(item.size)}
                </small>
              </button>
            ))}
            {!searchResults.length && <p>{t("noSearchResults")}</p>}
            {searchLimited && <p>{t("searchLimited")}</p>}
          </div>
        )}
        <div className="button-row mb-4">
          {["newFile", "newDirectory"].map((action) => (
            <button
              key={action}
              disabled={busy}
              onClick={() => {
                const name = window.prompt(t("fileName"));
                if (!name) return;
                void act(async () => {
                  if (action === "newFile")
                    await api("/files/content", "PUT", {
                      root,
                      path: full(name),
                      text: "",
                    });
                  else
                    await api("/files/action", "POST", {
                      root,
                      path: full(name),
                      action: "mkdir",
                    });
                  await load();
                });
              }}
            >
              {t(action)}
            </button>
          ))}
          <label className="upload-button">
            {t("upload")}
            <input
              type="file"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void act(async () => {
                  if (file.size > 8 * 1024 * 1024)
                    throw new Error("fileTooLarge");
                  const base64 = await new Promise<string>(
                    (resolve, reject) => {
                      const reader = new FileReader();
                      reader.onload = () =>
                        resolve(String(reader.result).split(",")[1]);
                      reader.onerror = reject;
                      reader.readAsDataURL(file);
                    },
                  );
                  await api("/files/content", "PUT", {
                    root,
                    path: full(file.name),
                    base64,
                  });
                  await load();
                });
                e.target.value = "";
              }}
            />
          </label>
          {selected.length > 0 && (
            <button
              className="danger bulk-delete"
              disabled={busy}
              onClick={deleteSelected}
            >
              {t("deleteSelected")} ({selected.length})
            </button>
          )}
        </div>
        <div className="file-list">
          {entries.map((e) => (
            <div className="file-row" key={e.name}>
              {!e.symlink && !e.protected && !e.directory && (
                <label className="file-selection">
                  <input
                    type="checkbox"
                    aria-label={t("selectFile") + " " + e.name}
                    checked={selected.includes(full(e.name))}
                    onChange={() => toggleSelected(full(e.name))}
                  />
                </label>
              )}
              <button
                className="file-name"
                disabled={e.symlink || e.protected || busy}
                title={e.protected ? t("environmentUseSettings") : undefined}
                onClick={() => {
                  if (!leave()) return;
                  setDirty(false);
                  setImage("");
                  if (!e.directory && /\.(png|jpe?g|gif|webp)$/i.test(e.name)) {
                    setFile(null);
                    setImage(full(e.name));
                    return;
                  }
                  if (e.directory) {
                    setPath(full(e.name));
                    setFile(null);
                  } else
                    void act(async () => {
                      const result = await api(
                        "/files/content?" + query(full(e.name)),
                      );
                      setFile({ name: full(e.name), text: result.text });
                    });
                }}
              >
                <Icon
                  name={
                    e.symlink ? "external" : e.directory ? "projects" : "files"
                  }
                />
                {e.name}
              </button>
              <small>{e.directory ? "—" : bytes(e.size)}</small>
              <div className="button-row">
                {e.protected && (
                  <Link
                    className="text-link"
                    to={"/projects/" + projectId + "?tab=environment"}
                  >
                    {t("environment")}
                  </Link>
                )}
                {!e.symlink && !e.protected && (
                  <a
                    className="text-link"
                    href={"/api/files/zip?" + query(full(e.name))}
                  >
                    {t("zipDownload")}
                  </a>
                )}
                {e.name.toLowerCase().endsWith(".zip") && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      const destination = window.prompt(
                        t("extractDestination"),
                      );
                      if (destination)
                        void act(async () => {
                          await api("/files/extract", "POST", {
                            root,
                            path: full(e.name),
                            destination,
                          });
                          await load();
                        });
                    }}
                  >
                    {t("extract")}
                  </button>
                )}
                {!e.directory && !e.symlink && !e.protected && (
                  <a
                    className="text-link"
                    href={
                      "/api/files/content?" +
                      query(full(e.name)) +
                      "&download=true"
                    }
                  >
                    {t("download")}
                  </a>
                )}
                <IconButton
                  icon="edit"
                  label={t("renameMove")}
                  disabled={busy || e.symlink || e.protected}
                  onClick={() => {
                    const destination = window.prompt(
                      t("destination"),
                      full(e.name),
                    );
                    if (!destination || destination === full(e.name)) return;
                    void act(async () => {
                      await api("/files/action", "POST", {
                        root,
                        path: full(e.name),
                        destination,
                        action: "move",
                      });
                      await load();
                    });
                  }}
                />
                <IconButton
                  icon="copy"
                  label={t("copy")}
                  disabled={busy || e.symlink || e.protected}
                  onClick={() => {
                    const destination = window.prompt(t("destination"));
                    if (!destination) return;
                    void act(async () => {
                      await api("/files/action", "POST", {
                        root,
                        path: full(e.name),
                        destination,
                        action: "copy",
                      });
                      await load();
                    });
                  }}
                />
                <IconButton
                  icon="delete"
                  label={t("delete")}
                  className="danger"
                  disabled={busy || e.symlink || e.protected}
                  onClick={() => {
                    if (!window.confirm(t("deleteConfirm") + " " + e.name))
                      return;
                    void act(async () => {
                      await api("/files/action", "POST", {
                        root,
                        path: full(e.name),
                        action: "delete",
                        confirm: true,
                      });
                      if (file?.name === full(e.name)) setFile(null);
                      await load();
                    });
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>
      {image && (
        <section className="panel mt-6">
          <h2>{t("previewImage")}</h2>
          <img
            className="image-preview"
            alt={image}
            src={"/api/files/image?" + query(image)}
          />
        </section>
      )}
      {file && (
        <section className="panel mt-6">
          <div className="section-head">
            <h2>
              {file.name}
              {dirty ? " *" : ""}
            </h2>
            {file.name.endsWith(".json") && (
              <button
                disabled={busy}
                onClick={() => {
                  try {
                    setFile({
                      ...file,
                      text:
                        JSON.stringify(JSON.parse(file.text), null, 2) + "\n",
                    });
                    setDirty(true);
                  } catch {
                    setError("invalidInput");
                  }
                }}
              >
                {t("formatJson")}
              </button>
            )}
            <button
              className="primary"
              disabled={busy || !dirty}
              onClick={() =>
                void act(async () => {
                  await api("/files/content", "PUT", {
                    root,
                    path: file.name,
                    text: file.text,
                    overwrite: true,
                  });
                  setDirty(false);
                  setMessage("fileSaved");
                  await load();
                })
              }
            >
              {t("save")}
            </button>
          </div>
          <Editor
            key={file.name}
            name={file.name}
            text={file.text}
            onChange={(text) => {
              setFile({ ...file, text });
              setDirty(true);
            }}
          />
        </section>
      )}
    </>
  );
}
