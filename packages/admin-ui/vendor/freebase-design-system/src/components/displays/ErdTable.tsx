import styles from "./ErdTable.module.css";

export interface ErdField {
  name: string;
  type: string;
  badge?: "pk" | "fk" | "opt";
}

export interface ErdIndex {
  name: string;
  fields: string[];
}

export type ErdStatus = "new" | "deleted" | "updated" | "stays";

export interface ErdTableProps {
  fields: ErdField[];
  indexes?: ErdIndex[];
  status?: ErdStatus;
  searchIndex?: string;
}

export const STATUS_LABEL: Record<ErdStatus, string> = {
  new: "NEW",
  deleted: "DELETED",
  updated: "FK UPDATED",
  stays: "UNCHANGED",
};

const badgeClass: Record<string, string> = {
  pk: styles.badgePk,
  fk: styles.badgeFk,
  opt: styles.badgeOpt,
};

export function ErdTable({ fields, indexes, searchIndex }: ErdTableProps) {
  return (
    <div className={styles.root}>
      <div className={styles.section}>
        <div className={styles.sectionLabel}>Fields</div>
        {fields.map((f) => (
          <div key={f.name} className={styles.fieldRow}>
            {f.badge && (
              <span className={`${styles.fieldBadge} ${badgeClass[f.badge] ?? ""}`}>
                {f.badge}
              </span>
            )}
            <span className={styles.fieldName}>{f.name}</span>
            <span className={styles.fieldType}>{f.type}</span>
          </div>
        ))}
      </div>

      {indexes && indexes.length > 0 && (
        <div className={styles.section}>
          <div className={styles.sectionLabel}>Indexes</div>
          {indexes.map((idx) => (
            <div key={idx.name} className={styles.indexRow}>
              <span className={styles.indexName}>{idx.name}</span>
              <span className={styles.indexFields}>[{idx.fields.join(", ")}]</span>
            </div>
          ))}
          {searchIndex && (
            <div className={styles.indexRow}>
              <span className={styles.indexName}>search</span>
              <span className={styles.indexFields}>{searchIndex}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
