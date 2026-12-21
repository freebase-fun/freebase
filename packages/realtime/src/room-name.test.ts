import { describe, expect, it } from 'vitest';
import {
  formatRoomName,
  isSafeRoomSegment,
  parseRoomName,
  toTargetKey,
} from './room-name.js';

describe('room-name', () => {
  describe('parseRoomName', () => {
    it('parses valid table room names', () => {
      const parsed = parseRoomName('table:posts:42:body');
      expect(parsed).toEqual({
        type: 'table',
        table: 'posts',
        id: '42',
        column: 'body',
        raw: 'table:posts:42:body',
      });
    });

    it('parses table rooms with UUID row IDs and underscores/hyphens', () => {
      const parsed = parseRoomName(
        'table:blog_posts:a1b2c3d4-e5f6-7890-abcd-ef1234567890:body_markdown',
      );
      expect(parsed).toEqual({
        type: 'table',
        table: 'blog_posts',
        id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        column: 'body_markdown',
        raw: 'table:blog_posts:a1b2c3d4-e5f6-7890-abcd-ef1234567890:body_markdown',
      });
    });

    it('parses valid file room names', () => {
      const parsed = parseRoomName('file:a1b2c3d4-e5f6-7890');
      expect(parsed).toEqual({
        type: 'file',
        id: 'a1b2c3d4-e5f6-7890',
        raw: 'file:a1b2c3d4-e5f6-7890',
      });
    });

    it('rejects malformed room names', () => {
      expect(parseRoomName('')).toBeNull();
      expect(parseRoomName('posts:42:body')).toBeNull();
      expect(parseRoomName('table:posts:42')).toBeNull();
      expect(parseRoomName('table:posts:42:body:extra')).toBeNull();
      expect(parseRoomName('file:')).toBeNull();
      expect(parseRoomName('file:abc:def')).toBeNull();
      expect(parseRoomName('unknown:123')).toBeNull();
    });

    it('rejects path traversal, slashes, whitespace, and null bytes', () => {
      expect(parseRoomName('table:../etc:1:body')).toBeNull();
      expect(parseRoomName('table:posts:..:body')).toBeNull();
      expect(parseRoomName('table:posts:a..b:body')).toBeNull();
      expect(parseRoomName('table:posts:1/2:body')).toBeNull();
      expect(parseRoomName('table:posts:1\\2:body')).toBeNull();
      expect(parseRoomName('table:posts:1\0:body')).toBeNull();
      expect(parseRoomName('file:../secret')).toBeNull();
      expect(parseRoomName('file:foo/bar')).toBeNull();
      expect(parseRoomName('file:foo bar')).toBeNull();
      expect(parseRoomName('file:.')).toBeNull();
    });
  });

  describe('formatRoomName', () => {
    it('formats table and file rooms', () => {
      expect(
        formatRoomName({ type: 'table', table: 'posts', id: '42', column: 'body' }),
      ).toBe('table:posts:42:body');
      expect(formatRoomName({ type: 'file', id: 'file-123' })).toBe('file:file-123');
    });

    it('throws on unsafe segments', () => {
      expect(() =>
        formatRoomName({ type: 'table', table: 'posts', id: '../1', column: 'body' }),
      ).toThrow();
      expect(() => formatRoomName({ type: 'file', id: 'a/b' })).toThrow();
    });
  });

  describe('toTargetKey', () => {
    it('returns table:column for table rooms and file:id for file rooms', () => {
      const tableRoom = parseRoomName('table:posts:42:body');
      const fileRoom = parseRoomName('file:abc-123');
      expect(tableRoom).not.toBeNull();
      expect(fileRoom).not.toBeNull();
      if (tableRoom !== null) {
        expect(toTargetKey(tableRoom)).toBe('posts:body');
      }
      if (fileRoom !== null) {
        expect(toTargetKey(fileRoom)).toBe('file:abc-123');
      }
    });
  });

  describe('isSafeRoomSegment', () => {
    it('validates safe and unsafe segments', () => {
      expect(isSafeRoomSegment('posts')).toBe(true);
      expect(isSafeRoomSegment('uuid-1234_5678')).toBe(true);
      expect(isSafeRoomSegment('')).toBe(false);
      expect(isSafeRoomSegment('..')).toBe(false);
      expect(isSafeRoomSegment('a/b')).toBe(false);
      expect(isSafeRoomSegment('a:b')).toBe(false);
    });
  });
});
