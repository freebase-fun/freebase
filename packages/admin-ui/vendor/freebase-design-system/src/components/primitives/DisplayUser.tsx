import styles from "./DisplayUser.module.css";

export interface DisplayUserProps {
  name: string;
  avatar: string;
  role: string;
}

export function DisplayUser({ name, avatar, role }: DisplayUserProps) {
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <span className={styles.wrapper}>
      {avatar ? (
        <img className={styles.avatar} src={avatar} alt={name} />
      ) : (
        <span className={styles.avatarFallback}>{initials}</span>
      )}
      <span className={styles.info}>
        <span className={styles.name}>{name}</span>
        <span className={styles.role}>{role}</span>
      </span>
    </span>
  );
}
