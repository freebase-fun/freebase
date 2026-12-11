import { ImagePlaceholder } from '@ds/components/primitives/ImagePlaceholder';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchFileContentBlob } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemUserRecord } from '../../api/types';
import styles from './UserAvatar.module.css';

export interface UserAvatarProps {
  user: Pick<SystemUserRecord, 'id' | 'email' | 'kind' | 'avatar_file_id'>;
  /** Optional override (e.g. unsaved draft avatar_file_id while editing). */
  avatarFileId?: string | null;
  size?: 'sm' | 'md' | 'lg';
}

export function UserAvatar({ user, avatarFileId, size = 'sm' }: UserAvatarProps) {
  const effectiveFileId =
    avatarFileId !== undefined ? avatarFileId : (user.avatar_file_id ?? null);

  const contentQuery = useQuery({
    queryKey: queryKeys.fileContent(effectiveFileId ?? ''),
    queryFn: () => fetchFileContentBlob(effectiveFileId ?? ''),
    enabled: Boolean(effectiveFileId),
    staleTime: 60_000,
    retry: false,
  });

  const [imgUrl, setImgUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!contentQuery.data) {
      setImgUrl(null);
      return;
    }
    const url = URL.createObjectURL(contentQuery.data);
    setImgUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [contentQuery.data]);

  const sizeCls =
    size === 'lg' ? styles.lg : size === 'md' ? styles.md : styles.sm;

  if (!imgUrl) {
    return <ImagePlaceholder size={size} shape="round" />;
  }

  return (
    <span className={`${styles.root} ${sizeCls}`}>
      <img
        src={imgUrl}
        alt={user.email ?? 'User avatar'}
        className={styles.img}
      />
    </span>
  );
}
