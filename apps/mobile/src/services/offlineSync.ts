import { Platform } from 'react-native';
import * as SQLite from 'expo-sqlite';
import { SyncOperationType, SyncStatus } from '@yoobic/shared-types';
import { YoobicApiClient } from '@yoobic/api-client';

export interface QueueItem {
  id: string;
  operationId: string;
  organizationId: string;
  operationType: SyncOperationType;
  entityId: string;
  payload: string;
  status: SyncStatus;
  retryCount: number;
  createdAt: string;
}

/**
 * Offline SQLite engine with single-flight init to avoid
 * NativeDatabase.prepareAsync NullPointerException when DB is not ready.
 */
class OfflineSyncEngine {
  private db: SQLite.SQLiteDatabase | null = null;
  private initPromise: Promise<void> | null = null;
  private webTaskCache: Map<string, any[]> = new Map();
  private webSyncQueue: QueueItem[] = [];

  /** Ensure DB is open before any query. Safe to call many times. */
  private async ensureDb(): Promise<boolean> {
    if (Platform.OS === 'web') return false;
    if (this.db) return true;
    if (!this.initPromise) {
      this.initPromise = this.initDatabase().finally(() => {
        // allow retry if init failed
        if (!this.db) this.initPromise = null;
      });
    }
    await this.initPromise;
    return !!this.db;
  }

  async initDatabase(): Promise<void> {
    if (Platform.OS === 'web') {
      try {
        const stored =
          typeof window !== 'undefined' ? localStorage.getItem('yoobic_web_task_cache') : null;
        if (stored) {
          this.webTaskCache = new Map(JSON.parse(stored));
        }
      } catch {
        /* ignore */
      }
      return;
    }

    if (this.db) return;

    try {
      const database = await SQLite.openDatabaseAsync('yoobic_offline.db');
      await database.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS cached_tasks (
          id TEXT PRIMARY KEY NOT NULL,
          organization_id TEXT NOT NULL,
          data TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_queue (
          id TEXT PRIMARY KEY NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          organization_id TEXT NOT NULL,
          operation_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL,
          retry_count INTEGER DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
      this.db = database;
      console.log('[OfflineSync] Local SQLite database initialized successfully.');
    } catch (error) {
      this.db = null;
      console.warn('[OfflineSync] Failed to initialize SQLite database:', error);
    }
  }

  async cacheTask(taskId: string, organizationId: string, taskData: any): Promise<void> {
    if (Platform.OS === 'web') {
      const existing = this.webTaskCache.get(organizationId) || [];
      const updated = existing.filter((t) => t.id !== taskId).concat(taskData);
      this.webTaskCache.set(organizationId, updated);
      try {
        if (typeof window !== 'undefined') {
          localStorage.setItem(
            'yoobic_web_task_cache',
            JSON.stringify(Array.from(this.webTaskCache.entries()))
          );
        }
      } catch {
        /* ignore */
      }
      return;
    }

    try {
      if (!(await this.ensureDb()) || !this.db) return;
      await this.db.runAsync(
        `INSERT OR REPLACE INTO cached_tasks (id, organization_id, data, updated_at) VALUES (?, ?, ?, ?)`,
        [taskId, organizationId, JSON.stringify(taskData), new Date().toISOString()]
      );
    } catch (e) {
      console.warn('[OfflineSync] cacheTask failed:', e);
    }
  }

  async cacheTasks(organizationId: string, tasks: any[]): Promise<void> {
    if (!Array.isArray(tasks)) return;
    for (const task of tasks) {
      if (task?.id) await this.cacheTask(task.id, organizationId, task);
    }
  }

  async getCachedTasks(organizationId: string): Promise<any[]> {
    if (Platform.OS === 'web') {
      return this.webTaskCache.get(organizationId) || [];
    }

    try {
      if (!(await this.ensureDb()) || !this.db) return [];
      const rows = await this.db.getAllAsync<{ data: string }>(
        `SELECT data FROM cached_tasks WHERE organization_id = ? ORDER BY updated_at DESC`,
        [organizationId]
      );
      return (rows || [])
        .map((r) => {
          try {
            return JSON.parse(r.data);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch (e) {
      console.warn('[OfflineSync] getCachedTasks failed:', e);
      return [];
    }
  }

  async queueOperation(
    operationId: string,
    organizationId: string,
    operationType: SyncOperationType,
    entityId: string,
    payload: any
  ): Promise<void> {
    const item: QueueItem = {
      id: operationId,
      operationId,
      organizationId,
      operationType,
      entityId,
      payload: JSON.stringify(payload ?? {}),
      status: 'PENDING' as SyncStatus,
      retryCount: 0,
      createdAt: new Date().toISOString(),
    };

    if (Platform.OS === 'web') {
      this.webSyncQueue = this.webSyncQueue.filter((q) => q.operationId !== operationId).concat(item);
      return;
    }

    try {
      if (!(await this.ensureDb()) || !this.db) return;
      await this.db.runAsync(
        `INSERT OR REPLACE INTO sync_queue
          (id, operation_id, organization_id, operation_type, entity_id, payload, status, retry_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          item.id,
          item.operationId,
          item.organizationId,
          item.operationType,
          item.entityId,
          item.payload,
          item.status,
          item.retryCount,
          item.createdAt,
        ]
      );
    } catch (e) {
      console.warn('[OfflineSync] queueOperation failed:', e);
    }
  }

  async getPendingOperations(): Promise<QueueItem[]> {
    if (Platform.OS === 'web') {
      return this.webSyncQueue.filter((q) => q.status === 'PENDING' || q.status === 'FAILED');
    }

    try {
      if (!(await this.ensureDb()) || !this.db) return [];
      const rows = await this.db.getAllAsync<any>(
        `SELECT * FROM sync_queue WHERE status IN ('PENDING', 'FAILED') ORDER BY created_at ASC`
      );
      return (rows || []).map((r) => ({
        id: r.id,
        operationId: r.operation_id,
        organizationId: r.organization_id,
        operationType: r.operation_type,
        entityId: r.entity_id,
        payload: r.payload,
        status: r.status,
        retryCount: r.retry_count ?? 0,
        createdAt: r.created_at,
      }));
    } catch (e) {
      console.warn('[OfflineSync] getPendingOperations failed:', e);
      return [];
    }
  }

  async markOperationStatus(id: string, status: SyncStatus): Promise<void> {
    if (Platform.OS === 'web') {
      const op = this.webSyncQueue.find((q) => q.id === id);
      if (op) op.status = status;
      return;
    }

    try {
      if (!(await this.ensureDb()) || !this.db) return;
      await this.db.runAsync(`UPDATE sync_queue SET status = ? WHERE id = ?`, [status, id]);
    } catch (e) {
      console.warn('[OfflineSync] markOperationStatus failed:', e);
    }
  }

  async syncPendingQueue(
    apiClient: YoobicApiClient
  ): Promise<{ synced: number; failed: number }> {
    const pending = await this.getPendingOperations();
    let synced = 0;
    let failed = 0;

    for (const op of pending) {
      if (op.retryCount >= 5) {
        await this.markOperationStatus(op.id, 'FAILED' as SyncStatus);
        failed++;
        continue;
      }

      try {
        const payload = JSON.parse(op.payload || '{}');
        let res: any;

        if (op.operationType === 'TASK_SUBMIT') {
          res = await apiClient.submitTask(op.entityId, payload);
        } else if (op.operationType === 'TASK_START') {
          res = await apiClient.startTask(op.entityId);
        }

        if (res && res.success) {
          await this.markOperationStatus(op.id, 'SYNCED' as SyncStatus);
          synced++;
        } else {
          if (Platform.OS !== 'web' && (await this.ensureDb()) && this.db) {
            await this.db.runAsync(
              `UPDATE sync_queue SET retry_count = retry_count + 1 WHERE id = ?`,
              [op.id]
            );
          } else if (Platform.OS === 'web') {
            op.retryCount += 1;
          }
          failed++;
        }
      } catch (err) {
        console.warn(`[OfflineSync] Sync failed for operation ${op.id}:`, err);
        failed++;
      }
    }

    return { synced, failed };
  }

  async clearOrganizationData(organizationId: string): Promise<void> {
    if (Platform.OS === 'web') {
      this.webTaskCache.delete(organizationId);
      this.webSyncQueue = this.webSyncQueue.filter((q) => q.organizationId !== organizationId);
      try {
        if (typeof window !== 'undefined') localStorage.removeItem('yoobic_web_task_cache');
      } catch {
        /* ignore */
      }
      return;
    }

    try {
      if (!(await this.ensureDb()) || !this.db) return;
      await this.db.runAsync(`DELETE FROM cached_tasks WHERE organization_id = ?`, [organizationId]);
      await this.db.runAsync(`DELETE FROM sync_queue WHERE organization_id = ?`, [organizationId]);
      console.log(`[OfflineSync] Cleared offline cache for organization ${organizationId}.`);
    } catch (e) {
      console.warn('[OfflineSync] clearOrganizationData failed:', e);
    }
  }
}

export const offlineSyncEngine = new OfflineSyncEngine();
