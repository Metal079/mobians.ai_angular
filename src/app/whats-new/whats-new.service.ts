import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from 'src/environments/environment';
import { SKIP_AUTH } from '../auth/auth.interceptor';

/**
 * "What's new": posts an admin writes (backend: announcements.py), shown behind
 * the bell in the Image / Video / Characters switch. The bell only exists once
 * something has been published, and shows a dot until the newest post has been
 * opened in this browser.
 */
export interface Announcement {
  id: number;
  title: string;
  /** Plain text for notifications and clients without formatting support. */
  body: string;
  body_html?: string | null;
  link_url: string | null;
  link_label: string | null;
  published_at: string | null;
}

/** How many people interacted with a post; each person counts once per kind (backend: announcement_events). */
export interface AnnouncementStats {
  views: number;
  views_signed_in: number;
  link_clicks: number;
  push_taps: number;
}

/** What the admin screen sees in addition. */
export interface AdminAnnouncement extends Announcement {
  status: 'draft' | 'published' | 'archived';
  send_push: boolean;
  post_to_discord: boolean;
  discord_posted_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Null while the server cannot count yet (before its migration). */
  stats?: AnnouncementStats | null;
}

/** view: the post's title was on screen; link: its button was clicked; push_tap: its notification was tapped. */
export type AnnouncementEvent = 'view' | 'link' | 'push_tap';

export interface AdminAnnouncementList {
  announcements: AdminAnnouncement[];
  /** Devices with news notifications switched on: how far a push would reach. */
  news_devices: number;
  discord_configured: boolean;
}

export interface AnnouncementDraft {
  title: string;
  body: string;
  body_html?: string | null;
  link_url: string | null;
  link_label: string | null;
}

export interface PublishResult {
  announcement: AdminAnnouncement;
  push: 'queued' | 'not_requested';
  discord: 'posted' | 'failed' | 'already_posted' | 'not_configured' | 'not_requested' | 'posting';
}

const LAST_SEEN_KEY = 'whats-new:last-seen-id';
/** Events this browser has already reported, so each is sent once. */
const COUNTED_KEY = 'whats-new:counted';
const MAX_COUNTED = 300;
/** The browser's own random id, created by NotificationService; counts people who are not signed in. */
const BROWSER_ID_KEY = 'notifications-user-id';

@Injectable({ providedIn: 'root' })
export class WhatsNewService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;
  private loadStarted = false;
  private readonly lastSeenId = signal(this.readLastSeenId());

  readonly posts = signal<Announcement[]>([]);
  readonly isOpen = signal(false);
  /** True while the list is being fetched, so an empty dialog says "Loading" rather than "Nothing new yet". */
  readonly loading = signal(false);
  readonly hasUnread = computed(() => this.newestId() > this.lastSeenId());

  /** Fetch the published posts once per visit. Failing quietly just means no bell. */
  load(): void {
    if (this.loadStarted) return;
    this.loadStarted = true;
    void this.refresh();
  }

  /**
   * Fetch the published posts. The list is public and the same for everyone, sent without credentials, and
   * the server lets browsers reuse it for five minutes. `afterChange` is for the admin who has just
   * published or removed a post: it skips the browser's stored copy and replaces it, so the change shows at
   * once in their own browser (and stays shown if they reload).
   */
  async refresh(afterChange = false): Promise<void> {
    this.loading.set(true);
    try {
      const url = `${this.base}/announcements`;
      const response: { announcements: Announcement[] } | null = afterChange
        ? await (await fetch(url, { cache: 'reload' })).json()
        : await firstValueFrom(this.http.get<{ announcements: Announcement[] }>(url, { context: new HttpContext().set(SKIP_AUTH, true) }));
      this.posts.set(Array.isArray(response?.announcements) ? response.announcements : []);
    } catch {
      this.loadStarted = false;      // allow another try on the next page
    } finally {
      this.loading.set(false);
    }
  }

  open(): void {
    this.isOpen.set(true);
    this.markSeen();
  }

  /**
   * A news notification was tapped: show the posts straight away. The list is fetched fresh, because the
   * browser may hold a copy from before the post the notification is about was published. The tap is counted
   * for `postId` (notifications sent before it was included are about the newest post).
   */
  async openFromNotification(postId?: number | null): Promise<void> {
    this.loadStarted = true;
    this.isOpen.set(true);
    await this.refresh(true);
    const tapped = postId || this.newestId();
    if (tapped) this.record(tapped, 'push_tap');
    if (this.isOpen()) this.markSeen();
  }

  /**
   * Count this person once for a post, for the admin screen's numbers. The server counts an account, or this
   * browser's own id when signed out. Fire and forget: a failure is only a lost count, tried again next visit.
   */
  record(postId: number, kind: AnnouncementEvent): void {
    const key = `${postId}:${kind}`;
    if (this.counted.has(key)) return;
    this.counted.add(key);
    this.http.post(`${this.base}/announcements/${postId}/events`, { kind, client_id: this.browserId() }).subscribe({
      next: () => this.saveCounted(),
      error: () => this.counted.delete(key)
    });
  }

  close(): void {
    this.isOpen.set(false);
  }

  private newestId(): number {
    return this.posts().reduce((newest, post) => Math.max(newest, post.id), 0);
  }

  private markSeen(): void {
    const newest = this.newestId();
    if (newest <= this.lastSeenId()) return;
    this.lastSeenId.set(newest);
    try {
      localStorage.setItem(LAST_SEEN_KEY, String(newest));
    } catch {
      // Storage unavailable: the dot comes back on the next visit.
    }
  }

  private readLastSeenId(): number {
    try {
      return Number(localStorage.getItem(LAST_SEEN_KEY)) || 0;
    } catch {
      return 0;
    }
  }

  private readonly counted = new Set<string>(this.readCounted());

  private readCounted(): string[] {
    try {
      const stored = JSON.parse(localStorage.getItem(COUNTED_KEY) || '[]');
      return Array.isArray(stored) ? stored.filter(item => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  private saveCounted(): void {
    try {
      localStorage.setItem(COUNTED_KEY, JSON.stringify([...this.counted].slice(-MAX_COUNTED)));
    } catch {
      // Storage unavailable: the server ignores repeats anyway.
    }
  }

  private browserId(): string | undefined {
    try {
      return localStorage.getItem(BROWSER_ID_KEY) || undefined;
    } catch {
      return undefined;
    }
  }

  // --- admin screen (the auth interceptor adds the session; the backend checks the admin role) ---

  adminList(): Promise<AdminAnnouncementList> {
    return firstValueFrom(this.http.get<AdminAnnouncementList>(`${this.base}/admin/announcements`));
  }

  async adminSave(draft: AnnouncementDraft, id?: number, images?: ReadonlyMap<string, File>): Promise<AdminAnnouncement> {
    let payload: AnnouncementDraft | FormData = draft;
    if (images?.size) {
      const form = new FormData();
      form.append('post', JSON.stringify(draft));
      images.forEach((file, key) => form.append(key, file));
      payload = form;
    }
    const request = id == null
      ? this.http.post<{ announcement: AdminAnnouncement }>(`${this.base}/admin/announcements`, payload)
      : this.http.patch<{ announcement: AdminAnnouncement }>(`${this.base}/admin/announcements/${id}`, payload);
    return (await firstValueFrom(request)).announcement;
  }

  adminPublish(id: number, options: { send_push: boolean; post_to_discord: boolean }): Promise<PublishResult> {
    return firstValueFrom(this.http.post<PublishResult>(`${this.base}/admin/announcements/${id}/publish`, options));
  }

  async adminArchive(id: number): Promise<AdminAnnouncement> {
    return (await firstValueFrom(this.http.post<{ announcement: AdminAnnouncement }>(
      `${this.base}/admin/announcements/${id}/archive`, {}))).announcement;
  }

  async adminDelete(id: number): Promise<void> {
    await firstValueFrom(this.http.delete(`${this.base}/admin/announcements/${id}`));
  }
}
