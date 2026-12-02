import type { ReactNode } from 'react';
import styles from './AuthPageShell.module.css';

export interface AuthPageShellProps {
  children: ReactNode;
}

export function AuthPageShell({ children }: AuthPageShellProps) {
  return (
    <div className={styles.backdrop}>
      <main className={styles.container}>{children}</main>
    </div>
  );
}
