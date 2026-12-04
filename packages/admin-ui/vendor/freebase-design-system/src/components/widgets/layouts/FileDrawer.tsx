import { type ReactNode, useState } from "react";
import { CategoryItem } from "../../displays/CategoryItem";
import { FileRow } from "../../displays/FileRow";
import { FolderRow } from "../../displays/FolderRow";
import { QuotaBar } from "../../displays/QuotaBar";
import { Icon } from "../../primitives/Icon";
import styles from "./FileDrawer.module.css";

/* ── Data shapes ───────────────────────────────────────────── */

export interface FileDrawerFile {
  name: string;
  type: string;
  size: string;
  modified: string;
  icon: ReactNode;
}

export interface FileDrawerFolder {
  name: string;
  icon: ReactNode;
}

export interface FileDrawerNavLink {
  label: string;
  icon: ReactNode;
  count?: number;
  active?: boolean;
}

export interface FileDrawerProps {
  quota?: { used: string; total: string; percent: number };
  navLinks?: FileDrawerNavLink[];
  folders?: FileDrawerFolder[];
  recentFiles?: FileDrawerFile[];
  onSelectNav?: (index: number) => void;
  onSelectFolder?: (index: number) => void;
  onSelectFile?: (index: number) => void;
  onUpload?: () => void;
}

/* ── Section toggle ────────────────────────────────────────── */

function SectionToggle({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.sectionToggle}
      onClick={onToggle}
      aria-expanded={open}
    >
      <span className={open ? styles.chevronOpen : styles.chevronClosed}>
        <Icon name="chevron-down" size={12} />
      </span>
      <span className={styles.sectionLabel}>{label}</span>
    </button>
  );
}

/* ── Main component ────────────────────────────────────────── */

export function FileDrawer({
  quota,
  navLinks = [],
  folders = [],
  recentFiles = [],
  onSelectNav,
  onSelectFolder,
  onSelectFile,
  onUpload,
}: FileDrawerProps) {
  const [foldersOpen, setFoldersOpen] = useState(true);
  const [activeNav, setActiveNav] = useState<number | null>(() => {
    const idx = navLinks.findIndex((l) => l.active);
    return idx >= 0 ? idx : null;
  });

  return (
    <div className={styles.root} aria-label="Files & Assets">
      {/* Header */}
      <div className={styles.header}>
        <span className={styles.title}>Files &amp; Assets</span>
      </div>

      <div className={styles.scroll}>
        {/* Quota */}
        {quota && (
          <div className={styles.quotaWrap}>
            <QuotaBar
              used={quota.used}
              total={quota.total}
              percent={quota.percent}
            />
          </div>
        )}

        {/* Nav links */}
        {navLinks.length > 0 && (
          <div className={styles.navLinks}>
            {navLinks.map((link, i) => {
              const isActive = activeNav === i;
              return (
                <button
                  key={`nav-${link.label}-${i}`}
                  type="button"
                  className={styles.rowButton}
                  onClick={() => {
                    setActiveNav(i);
                    onSelectNav?.(i);
                  }}
                >
                  <CategoryItem
                    label={link.label}
                    icon={link.icon}
                    count={link.count}
                    active={isActive}
                  />
                </button>
              );
            })}
          </div>
        )}

        {/* Folders */}
        {folders.length > 0 && (
          <section className={styles.section}>
            <SectionToggle
              label="Folders"
              open={foldersOpen}
              onToggle={() => setFoldersOpen((v) => !v)}
            />
            {foldersOpen && (
              <div className={styles.sectionBody}>
                {folders.map((f, i) => (
                  <button
                    key={`folder-${f.name}-${i}`}
                    type="button"
                    className={styles.rowButton}
                    onClick={() => onSelectFolder?.(i)}
                  >
                    <FolderRow name={f.name} icon={f.icon} />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Recent files */}
        {recentFiles.length > 0 && (
          <section className={styles.section}>
            <div className={styles.sectionStatic}>
              <span className={styles.sectionLabel}>Recent uploads</span>
            </div>
            <div className={styles.sectionBody}>
              {recentFiles.map((f, i) => (
                <button
                  key={`file-${f.name}-${i}`}
                  type="button"
                  className={styles.rowButton}
                  onClick={() => onSelectFile?.(i)}
                >
                  <FileRow
                    name={f.name}
                    type={f.type}
                    size={f.size}
                    modified={f.modified}
                    icon={f.icon}
                  />
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
