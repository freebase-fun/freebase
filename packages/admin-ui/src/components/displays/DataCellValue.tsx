import { Icon } from '@ds/components/primitives/Icon';
import type { ManagedColumnMetadata, ManagedForeignKeyMetadata } from '../../api/types';
import styles from './DataCellValue.module.css';

export interface DataCellValueProps {
  value: unknown;
  column: ManagedColumnMetadata;
  foreignKey?: ManagedForeignKeyMetadata;
}

export function formatScalarValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

export function formatCellClipboardText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }
  return formatScalarValue(value);
}

export function formatCellPrettyValue(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }
  return formatScalarValue(value);
}

export function DataCellValue({ value, column, foreignKey }: DataCellValueProps) {
  if (value === null || value === undefined) {
    return <span className={styles.unset}>unset</span>;
  }

  if (foreignKey) {
    return (
      <span className={styles.fkWrap}>
        <span className={styles.fkIcon} aria-hidden>
          <Icon name="link-2" size={12} />
        </span>
        <span className={styles.fkText}>{formatScalarValue(value)}</span>
      </span>
    );
  }

  if (typeof value === 'boolean') {
    return (
      <span className={value ? styles.boolTrue : styles.boolFalse}>
        {value ? 'true' : 'false'}
      </span>
    );
  }

  if (typeof value === 'object') {
    return <span className={styles.jsonValue}>{JSON.stringify(value)}</span>;
  }

  if (column.isEnum) {
    return <span className={styles.enumBadge}>{formatScalarValue(value)}</span>;
  }

  if (
    column.isPrimaryKey ||
    column.udtName === 'uuid' ||
    column.jsonType === 'number' ||
    column.jsonType === 'integer' ||
    column.isLargeInteger
  ) {
    return <span className={styles.monoValue}>{formatScalarValue(value)}</span>;
  }

  return <span className={styles.textValue}>{formatScalarValue(value)}</span>;
}
