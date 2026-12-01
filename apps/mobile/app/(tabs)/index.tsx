import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  StatusBar,
  RefreshControl,
  Modal,
  TextInput,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/context/AuthContext';
import { mobileApiClient } from '../../src/services/api';
import { offlineSyncEngine } from '../../src/services/offlineSync';

export default function HomeScreen() {
  const router = useRouter();
  const { user, orgId, currentOrg } = useAuth();

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isOfflineMode, setIsOfflineMode] = useState(false);

  const [analytics, setAnalytics] = useState<any>({
    totalTasks: 0,
    completionRate: 0,
    overdueTasks: 0,
    byStatus: { PENDING: 0, IN_PROGRESS: 0, SUBMITTED: 0, APPROVED: 0, REJECTED: 0 },
  });
  const [stores, setStores] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [communities, setCommunities] = useState<any[]>([]);

  // Search Modal
  const [isSearchModalVisible, setIsSearchModalVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any>({ tasks: [], stores: [], announcements: [] });
  const [isSearching, setIsSearching] = useState(false);

  // Notifications Modal
  const [isNotificationsModalVisible, setIsNotificationsModalVisible] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);

  const loadData = useCallback(async () => {
    try {
      const [analyticsRes, tasksRes, storesRes, commRes, notifRes] = await Promise.allSettled([
        mobileApiClient.getTaskAnalytics(),
        mobileApiClient.getTasks({ limit: 100 }),
        mobileApiClient.getStores(),
        mobileApiClient.listCommunities(),
        mobileApiClient.listNotifications(),
      ]);

      let isAnyOnlineSuccess = false;

      if (analyticsRes.status === 'fulfilled' && analyticsRes.value.success && analyticsRes.value.data) {
        setAnalytics(analyticsRes.value.data);
        isAnyOnlineSuccess = true;
      }

      if (tasksRes.status === 'fulfilled' && tasksRes.value.success && tasksRes.value.data) {
        const liveTasks = tasksRes.value.data || [];
        setTasks(liveTasks);
        // Real operator stats from loaded tasks
        const mine = liveTasks.filter(
          (t: any) => !t.assignedUserId || t.assignedUserId === user?.id
        );
        const total = mine.length;
        const done = mine.filter((t: any) =>
          ['SUBMITTED', 'APPROVED', 'COMPLETED'].includes(t.status)
        ).length;
        const inProg = mine.filter((t: any) => t.status === 'IN_PROGRESS').length;
        const todo = mine.filter((t: any) =>
          ['TODO', 'SCHEDULED', 'PENDING'].includes(t.status) || !t.status
        ).length;
        const approved = mine.filter((t: any) =>
          ['APPROVED', 'COMPLETED'].includes(t.status)
        ).length;
        setAnalytics({
          totalTasks: total,
          completionRate: total > 0 ? Math.round((done / total) * 100) : 0,
          overdueTasks: mine.filter(
            (t: any) =>
              t.dueDate &&
              new Date(t.dueDate) < new Date() &&
              !['APPROVED', 'COMPLETED', 'SUBMITTED'].includes(t.status)
          ).length,
          byStatus: {
            TODO: todo,
            IN_PROGRESS: inProg,
            SUBMITTED: mine.filter((t: any) => t.status === 'SUBMITTED').length,
            APPROVED: approved,
            REJECTED: mine.filter((t: any) => t.status === 'REJECTED').length,
          },
        });
        if (orgId) {
          await offlineSyncEngine.cacheTasks(orgId, liveTasks);
        }
        isAnyOnlineSuccess = true;
      }

      if (storesRes.status === 'fulfilled' && storesRes.value.success && storesRes.value.data) {
        setStores(storesRes.value.data || []);
        isAnyOnlineSuccess = true;
      }

      if (commRes.status === 'fulfilled' && commRes.value.success && commRes.value.data) {
        setCommunities(commRes.value.data || []);
        isAnyOnlineSuccess = true;
      }

      if (notifRes.status === 'fulfilled' && notifRes.value.success && Array.isArray(notifRes.value.data)) {
        setNotifications(notifRes.value.data);
        const unread = notifRes.value.data.filter((n: any) => !n.isRead).length;
        setUnreadNotificationsCount(unread);
      }

      if (!isAnyOnlineSuccess && orgId) {
        setIsOfflineMode(true);
        const cached = await offlineSyncEngine.getCachedTasks(orgId).catch(() => []);
        if (cached && cached.length > 0) {
          const pending = cached.filter((t) => t.status === 'PENDING' || t.status === 'TODO').length;
          const inProgress = cached.filter((t) => t.status === 'IN_PROGRESS').length;
          const submitted = cached.filter((t) => t.status === 'SUBMITTED').length;
          const approved = cached.filter((t) => t.status === 'APPROVED' || t.status === 'COMPLETED').length;
          const total = cached.length;
          const rate = total > 0 ? Math.round((approved / total) * 100) : 0;

          setAnalytics({
            totalTasks: total,
            completionRate: rate,
            overdueTasks: 0,
            byStatus: { PENDING: pending, IN_PROGRESS: inProgress, SUBMITTED: submitted, APPROVED: approved, REJECTED: 0 },
          });
        }
      } else {
        setIsOfflineMode(false);
      }
    } catch (err) {
      console.warn('[HomeScreen] Data loading error, falling back to cache:', err);
      setIsOfflineMode(true);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [orgId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  const onRefresh = () => {
    setIsRefreshing(true);
    loadData();
  };

  // Live Global Search Handler
  const handleSearch = async (text: string) => {
    setSearchQuery(text);
    if (!text.trim()) {
      setSearchResults({ tasks: [], stores: [], announcements: [] });
      return;
    }

    setIsSearching(true);
    try {
      const res = await mobileApiClient.globalSearch(text.trim());
      if (res.success && res.data) {
        setSearchResults(res.data);
      }
    } catch (err) {
      console.warn('[Search] Global search error:', err);
    } finally {
      setIsSearching(false);
    }
  };

  const handleNotificationPress = async (n: any) => {
    try {
      if (!n.isRead && n.id) {
        await mobileApiClient.markNotificationAsRead?.(n.id);
        setNotifications((prev) =>
          prev.map((x) => (x.id === n.id ? { ...x, isRead: true } : x))
        );
        setUnreadNotificationsCount((c) => Math.max(0, c - 1));
      }
    } catch { /* ignore */ }
    setIsNotificationsModalVisible(false);
    const taskId = n.metadata?.entityId || n.metadata?.taskId || n.entityId;
    const entityType = n.metadata?.entityType || (taskId ? 'task' : null);
    if (entityType === 'task' && taskId) {
      router.push(`/mission/${taskId}`);
      return;
    }
    // fallback: missions tab
    router.push('/(tabs)/tasks');
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await mobileApiClient.markAllNotificationsAsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadNotificationsCount(0);
      Alert.alert('Notifications', 'Toutes les alertes ont été marquées comme lues.');
    } catch {}
  };

  const [calendarVisible, setCalendarVisible] = useState(false);

  const handleOpenCalendar = () => setCalendarVisible(true);

  const statusFr: Record<string, string> = {
    TODO: 'À faire',
    SCHEDULED: 'Planifiée',
    IN_PROGRESS: 'En cours',
    SUBMITTED: 'Soumise',
    APPROVED: 'Approuvée',
    REJECTED: 'Rejetée',
    COMPLETED: 'Terminée',
    CANCELLED: 'Annulée',
  };

  const statusColor: Record<string, { bg: string; text: string }> = {
    TODO: { bg: '#EFF6FF', text: '#2563EB' },
    SCHEDULED: { bg: '#F5F3FF', text: '#7C3AED' },
    IN_PROGRESS: { bg: '#FFF7ED', text: '#EA580C' },
    SUBMITTED: { bg: '#ECFEFF', text: '#0891B2' },
    APPROVED: { bg: '#ECFDF5', text: '#059669' },
    COMPLETED: { bg: '#ECFDF5', text: '#059669' },
    REJECTED: { bg: '#FEF2F2', text: '#DC2626' },
    CANCELLED: { bg: '#F1F5F9', text: '#64748B' },
  };

  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const formatDayHeader = (key: string) => {
    const [y, m, d] = key.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const today = new Date();
    const tomorrow = new Date();
    tomorrow.setDate(today.getDate() + 1);
    if (dayKey(today) === key) return "Aujourd'hui";
    if (dayKey(tomorrow) === key) return 'Demain';
    return date.toLocaleDateString('fr-CA', { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const calendarGroups = (() => {
    const map = new Map<string, any[]>();
    (tasks || []).forEach((task: any) => {
      const raw = task.dueDate || task.createdAt;
      if (!raw) return;
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) return;
      const key = dayKey(d);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(task);
    });
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, items]) => ({
        key,
        label: formatDayHeader(key),
        items: items.sort((a: any, b: any) => {
          const ta = new Date(a.dueDate || a.createdAt).getTime();
          const tb = new Date(b.dueDate || b.createdAt).getTime();
          return ta - tb;
        }),
      }));
  })();

  const calendarStats = {
    total: (tasks || []).length,
    overdue: (tasks || []).filter(
      (t: any) =>
        t.dueDate &&
        new Date(t.dueDate) < new Date() &&
        !['SUBMITTED', 'APPROVED', 'COMPLETED', 'CANCELLED'].includes(t.status)
    ).length,
    today: calendarGroups.find((g) => g.label === "Aujourd'hui")?.items.length || 0,
  };

  const todoCount = (analytics.byStatus?.PENDING || 0) + (analytics.byStatus?.TODO || 0);
  const startedCount = analytics.byStatus?.IN_PROGRESS || 0;
  const doneCount = (analytics.byStatus?.APPROVED || 0) + (analytics.byStatus?.COMPLETED || 0);
  const toValidateCount = analytics.byStatus?.SUBMITTED || 0;
  const totalTasks = analytics.totalTasks || (todoCount + startedCount + doneCount + toValidateCount);
  const overdueCount = analytics.overdueTasks || 0;
  const completionPercent = analytics.completionRate || (totalTasks > 0 ? Math.round((doneCount / totalTasks) * 100) : 0);

  const displayName = user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : user?.email || 'Collaborateur';

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />

      {/* Top Application Header Bar */}
      <View style={styles.topHeader}>
        <View style={styles.headerLeft}>
          <TouchableOpacity onPress={() => router.push('/profile')} style={styles.avatarWrapper}>
            <View style={styles.avatarCircle}>
              <Text style={styles.avatarInitials}>
                {(user?.firstName?.[0] || 'U') + (user?.lastName?.[0] || '')}
              </Text>
            </View>
            <View style={[styles.onlineBadge, isOfflineMode && { backgroundColor: '#F59E0B' }]} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.iconCircleButton} onPress={() => setIsSearchModalVisible(true)}>
            <Text style={styles.headerIcon}>🔍</Text>
          </TouchableOpacity>
        </View>

        {/* Center Stylized YOOBIC 'y' Logo */}
        <View style={styles.centerLogo}>
          <Text style={styles.yoobicY}>y</Text>
        </View>

        {/* Header Right Actions */}
        <View style={styles.headerRight}>
          <TouchableOpacity
            style={styles.headerActionBtn}
            onPress={() => setIsNotificationsModalVisible(true)}
          >
            <Text style={styles.headerActionIcon}>🔔</Text>
            {unreadNotificationsCount > 0 && (
              <View style={styles.notifBadge}>
                <Text style={styles.notifBadgeText}>{unreadNotificationsCount}</Text>
              </View>
            )}
          </TouchableOpacity>
          <TouchableOpacity style={styles.headerActionBtn} onPress={handleOpenCalendar}>
            <Text style={styles.headerActionIcon}>📅</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.headerActionBtn} onPress={() => router.push('/community')}>
            <Text style={styles.headerActionIcon}>💬</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Offline Mode Banner */}
      {isOfflineMode && (
        <View style={styles.offlineBanner}>
          <Text style={styles.offlineBannerText}>⚡ Mode Hors-Ligne • Données chargées depuis SQLite</Text>
        </View>
      )}

      <ScrollView
        style={styles.container}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} colors={['#2563EB']} />}
      >
        {/* User Greeting */}
        <View style={styles.greetingSection}>
          <Text style={styles.greetingText}>👋 Bonjour, {displayName}</Text>
          <Text style={styles.orgSubtitle}>{currentOrg?.name || 'Organisation Active'}</Text>
        </View>

        {/* 1. ACTIVITY HUB CARD */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Activity Hub</Text>
            <TouchableOpacity onPress={onRefresh}>
              <Text style={styles.menuDots}>🔄</Text>
            </TouchableOpacity>
          </View>

          {/* Donut Progress Centerpiece */}
          <View style={styles.donutWrapper}>
            <Text style={styles.donutDateHeader}>{totalTasks} Aujourd'hui</Text>
            <View style={styles.donutCircle}>
              <View style={styles.donutInner}>
                <Text style={styles.donutStatGray}>À faire: {todoCount}</Text>
                <Text style={styles.donutStatYellow}>Démarré: {startedCount}</Text>
                <Text style={styles.donutStatGreen}>Fait: {doneCount}</Text>
              </View>
            </View>
          </View>

          {/* Alert Banner */}
          <TouchableOpacity
            style={[styles.redAlertBanner, overdueCount === 0 && { backgroundColor: '#F0FDF4' }]}
            onPress={() => router.push('/tasks')}
          >
            <Text style={[styles.redAlertText, overdueCount === 0 && { color: '#16A34A' }]}>
              {overdueCount > 0 ? `${overdueCount} Sites en retard` : '✅ Tous les sites sont à jour'}
            </Text>
          </TouchableOpacity>

          {/* Action Pills Row */}
          <View style={styles.actionsPillRow}>
            <TouchableOpacity style={styles.greenPill} onPress={() => router.push('/tasks')}>
              <Text style={styles.greenPillText}>{toValidateCount} À valider</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.bluePill} onPress={() => router.push('/tasks')}>
              <Text style={styles.bluePillText}>{todoCount} Nouvelle tâche</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 2. STATUT D'EXÉCUTION */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Statut d'exécution</Text>
            <TouchableOpacity onPress={() => router.push('/tasks')}>
              <Text style={styles.seeAllText}>Tout voir</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.overdueBigBox, overdueCount === 0 && { backgroundColor: '#F0FDF4', borderColor: '#DCFCE7' }]}>
            <Text style={styles.alarmIcon}>{overdueCount > 0 ? '⏰' : '🎯'}</Text>
            <Text style={[styles.overdueBigNumber, overdueCount === 0 && { color: '#16A34A' }]}>
              {overdueCount > 0 ? overdueCount : `${completionPercent}%`}
            </Text>
            <Text style={[styles.overdueLabel, overdueCount === 0 && { color: '#15803D' }]}>
              {overdueCount > 0 ? 'Missions nécessitant une action prioritaire' : 'Taux global de conformité et complétion'}
            </Text>
          </View>
        </View>

        {/* 3. ACTIVITÉS DU JOUR */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <View style={styles.titleWithBadge}>
              <Text style={styles.cardTitle}>Activités du jour</Text>
              <View style={styles.newBadge}>
                <Text style={styles.newBadgeText}>Live</Text>
              </View>
            </View>
            <TouchableOpacity onPress={() => router.push('/tasks')}>
              <Text style={styles.seeAllText}>Détails</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.activityTodayRow}>
            <View style={styles.activityPillsCol}>
              <TouchableOpacity style={styles.pillOverdue} onPress={() => router.push('/tasks')}>
                <Text style={styles.pillOverdueIcon}>⏰</Text>
                <Text style={styles.pillOverdueText}>{overdueCount} En retard</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.pillTodo} onPress={() => router.push('/tasks')}>
                <Text style={styles.pillTodoIcon}>☑️</Text>
                <Text style={styles.pillTodoText}>{todoCount} À faire</Text>
              </TouchableOpacity>
            </View>

            {/* Circular Gauge */}
            <View style={styles.gaugeContainer}>
              <View style={styles.gaugeCircle}>
                <Text style={styles.gaugePercent}>{completionPercent}%</Text>
              </View>
              <Text style={styles.gaugeLabel}>Complétion</Text>
            </View>
          </View>
        </View>

        {/* 4. SITES LIST */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Sites</Text>
            <TouchableOpacity onPress={() => router.push('/tasks')}>
              <Text style={styles.seeAllText}>Voir tous</Text>
            </TouchableOpacity>
          </View>

          {stores.length === 0 ? (
            <View style={styles.emptyStoreBox}>
              <Text style={styles.emptyStoreText}>Chargement des établissements assignés...</Text>
            </View>
          ) : (
            stores.slice(0, 3).map((st, idx) => (
              <View key={st.id || idx}>
                <TouchableOpacity style={styles.siteItem} onPress={() => router.push('/tasks')}>
                  <View style={styles.siteTopRow}>
                    <View style={styles.siteThumbPlaceholder}>
                      <Text style={styles.siteThumbText}>🏢</Text>
                    </View>
                    <View style={styles.siteMeta}>
                      <View style={styles.siteTitleRow}>
                        <Text style={styles.siteName}>{st.code || st.name}</Text>
                        <Text style={styles.siteDistance}>📍</Text>
                      </View>
                      <Text style={styles.siteAddress}>{[st.address, st.city, st.province, st.postalCode, st.country || 'Canada'].filter(Boolean).join(', ') || st.name}</Text>
                      {st.name && st.code ? <Text style={[styles.siteAddress, { marginTop: 2, color: '#94A3B8' }]}>{st.name}</Text> : null}
                      <Text style={styles.siteLastVisit}>{st.region?.name || 'Région Standard'}</Text>
                    </View>
                  </View>

                  <View style={styles.siteMetricsGrid}>
                    <View style={styles.metricCol}>
                      <Text style={styles.metricLabel}>À faire</Text>
                      <Text style={styles.metricVal}>{(tasks || []).filter((t: any) => t.storeId === st.id && ['TODO','PENDING'].includes(t.status)).length}</Text>
                    </View>
                    <View style={styles.metricCol}>
                      <Text style={styles.metricLabel}>Complétion</Text>
                      <Text style={styles.metricVal}>{(() => { const s=(tasks||[]).filter((t:any)=>t.storeId===st.id); const d=s.filter((t:any)=>['APPROVED','COMPLETED'].includes(t.status)).length; return s.length?Math.round(d/s.length*100):0; })()}%</Text>
                    </View>
                    <View style={styles.metricCol}>
                      <Text style={styles.metricLabel}>En retard</Text>
                      <Text style={styles.metricVal}>{(tasks||[]).filter((t: any) => t.storeId === st.id && t.dueDate && new Date(t.dueDate) < new Date() && !['APPROVED','COMPLETED','REJECTED'].includes(t.status)).length}</Text>
                    </View>
                    <View style={styles.metricCol}>
                      <Text style={styles.metricLabel}>Complété</Text>
                      <Text style={styles.metricVal}>{(tasks||[]).filter((t: any) => t.storeId === st.id && ['APPROVED','COMPLETED'].includes(t.status)).length}</Text>
                    </View>
                  </View>
                </TouchableOpacity>
                {idx < Math.min(stores.length, 3) - 1 && <View style={styles.divider} />}
              </View>
            ))
          )}
        </View>

        {/* 5. COMMUNAUTÉS */}
        <View style={[styles.card, { marginBottom: 30 }]}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Communautés & Équipes</Text>
            <TouchableOpacity onPress={() => router.push('/community')}>
              <Text style={styles.seeAllText}>Tout voir</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.communityRow}>
            {communities.length === 0 ? (
              <TouchableOpacity style={styles.communityCircleItem} onPress={() => router.push('/community')}>
                <View style={styles.communityIconBox}>
                  <Text style={styles.communityEmoji}>📢</Text>
                </View>
                <Text style={styles.communityTitle}>Opérations</Text>
              </TouchableOpacity>
            ) : (
              communities.slice(0, 4).map((c, i) => (
                <TouchableOpacity key={c.id || i} style={styles.communityCircleItem} onPress={() => router.push('/community')}>
                  <View style={styles.communityIconBox}>
                    <Text style={styles.communityEmoji}>{i % 2 === 0 ? '🏬' : '🎯'}</Text>
                  </View>
                  <Text style={styles.communityTitle} numberOfLines={1}>{c.name}</Text>
                </TouchableOpacity>
              ))
            )}
          </View>
        </View>
      </ScrollView>

      {/* Interactive Global Search Modal */}
      <Modal visible={isSearchModalVisible} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.searchModalContent}>
            <View style={styles.searchHeader}>
              <TextInput
                style={styles.searchModalInput}
                placeholder="Rechercher missions, magasins, annonces..."
                placeholderTextColor="#94A3B8"
                autoFocus
                value={searchQuery}
                onChangeText={handleSearch}
              />
              <TouchableOpacity onPress={() => setIsSearchModalVisible(false)} style={styles.closeBtn}>
                <Text style={styles.closeBtnText}>Fermer</Text>
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1, padding: 16 }}>
              {isSearching ? (
                <ActivityIndicator color="#2563EB" style={{ marginTop: 20 }} />
              ) : searchQuery && searchResults.tasks?.length === 0 && searchResults.stores?.length === 0 ? (
                <Text style={styles.noResultsText}>Aucun résultat correspondant à votre recherche.</Text>
              ) : (
                <View>
                  {searchResults.tasks?.length > 0 && (
                    <View style={styles.searchGroup}>
                      <Text style={styles.searchGroupTitle}>Missions ({searchResults.tasks.length})</Text>
                      {searchResults.tasks.map((t: any) => (
                        <TouchableOpacity
                          key={t.id}
                          style={styles.searchResultItem}
                          onPress={() => {
                            setIsSearchModalVisible(false);
                            router.push('/tasks');
                          }}
                        >
                          <Text style={styles.searchResultItemTitle}>☑️ {t.title}</Text>
                          <Text style={styles.searchResultItemSub}>{t.status} • {t.priority}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}

                  {searchResults.stores?.length > 0 && (
                    <View style={styles.searchGroup}>
                      <Text style={styles.searchGroupTitle}>Établissements ({searchResults.stores.length})</Text>
                      {searchResults.stores.map((s: any) => (
                        <TouchableOpacity
                          key={s.id}
                          style={styles.searchResultItem}
                          onPress={() => {
                            setIsSearchModalVisible(false);
                            router.push('/tasks');
                          }}
                        >
                          <Text style={styles.searchResultItemTitle}>🏢 {s.name}</Text>
                          <Text style={styles.searchResultItemSub}>{s.code} • {s.city || 'Magasin'}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Interactive Notifications Modal */}
      
      <Modal visible={calendarVisible} transparent animationType="slide" onRequestClose={() => setCalendarVisible(false)}>
        <View style={styles.calOverlay}>
          <View style={styles.calSheet}>
            {/* Header */}
            <View style={styles.calHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.calTitle}>Calendrier</Text>
                <Text style={styles.calSubtitle}>
                  {new Date().toLocaleDateString('fr-CA', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </Text>
              </View>
              <TouchableOpacity style={styles.calCloseBtn} onPress={() => setCalendarVisible(false)}>
                <Text style={styles.calCloseText}>✕</Text>
              </TouchableOpacity>
            </View>

            {/* Summary chips */}
            <View style={styles.calStatsRow}>
              <View style={styles.calStatChip}>
                <Text style={styles.calStatNum}>{calendarStats.total}</Text>
                <Text style={styles.calStatLabel}>Total</Text>
              </View>
              <View style={[styles.calStatChip, { backgroundColor: '#EFF6FF' }]}>
                <Text style={[styles.calStatNum, { color: '#2563EB' }]}>{calendarStats.today}</Text>
                <Text style={styles.calStatLabel}>Aujourd'hui</Text>
              </View>
              <View style={[styles.calStatChip, { backgroundColor: calendarStats.overdue ? '#FEF2F2' : '#F8FAFC' }]}>
                <Text style={[styles.calStatNum, { color: calendarStats.overdue ? '#DC2626' : '#64748B' }]}>
                  {calendarStats.overdue}
                </Text>
                <Text style={styles.calStatLabel}>En retard</Text>
              </View>
            </View>

            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingBottom: 24 }}
              showsVerticalScrollIndicator={false}
            >
              {calendarGroups.length === 0 ? (
                <View style={styles.calEmpty}>
                  <Text style={styles.calEmptyEmoji}>📅</Text>
                  <Text style={styles.calEmptyTitle}>Aucune mission planifiée</Text>
                  <Text style={styles.calEmptyText}>
                    Les missions avec une date d'échéance apparaîtront ici, groupées par jour.
                  </Text>
                </View>
              ) : (
                calendarGroups.map((group) => (
                  <View key={group.key} style={styles.calDayBlock}>
                    <View style={styles.calDayHeader}>
                      <View style={styles.calDayDot} />
                      <Text style={styles.calDayLabel}>{group.label}</Text>
                      <View style={styles.calDayBadge}>
                        <Text style={styles.calDayBadgeText}>{group.items.length}</Text>
                      </View>
                    </View>

                    {group.items.map((task: any) => {
                      const when = new Date(task.dueDate || task.createdAt);
                      const timeLabel = when.toLocaleTimeString('fr-CA', {
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                      const isOverdue =
                        task.dueDate &&
                        new Date(task.dueDate) < new Date() &&
                        !['SUBMITTED', 'APPROVED', 'COMPLETED', 'CANCELLED'].includes(task.status);
                      const colors = statusColor[task.status] || { bg: '#F1F5F9', text: '#475569' };
                      return (
                        <TouchableOpacity
                          key={task.id}
                          style={[styles.calCard, isOverdue && styles.calCardOverdue]}
                          activeOpacity={0.75}
                          onPress={() => {
                            setCalendarVisible(false);
                            router.push(`/mission/${task.id}`);
                          }}
                        >
                          <View style={styles.calCardLeft}>
                            <Text style={[styles.calCardTime, isOverdue && { color: '#DC2626' }]}>
                              {task.dueDate ? timeLabel : '—'}
                            </Text>
                            {isOverdue ? <Text style={styles.calOverdueTag}>Retard</Text> : null}
                          </View>
                          <View style={styles.calCardBody}>
                            <Text style={styles.calCardTitle} numberOfLines={2}>
                              {task.title}
                            </Text>
                            {task.store?.name ? (
                              <Text style={styles.calCardStore} numberOfLines={1}>
                                📍 {task.store.name}
                                {task.store.code ? ` (${task.store.code})` : ''}
                              </Text>
                            ) : null}
                            <View style={styles.calCardFooter}>
                              <View style={[styles.calStatusPill, { backgroundColor: colors.bg }]}>
                                <Text style={[styles.calStatusText, { color: colors.text }]}>
                                  {statusFr[task.status] || task.status}
                                </Text>
                              </View>
                              <Text style={styles.calOpenLink}>Ouvrir →</Text>
                            </View>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={isNotificationsModalVisible} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.searchModalContent}>
            <View style={styles.notifHeader}>
              <Text style={styles.notifTitle}>Notifications & Alertes</Text>
              <TouchableOpacity onPress={() => setIsNotificationsModalVisible(false)}>
                <Text style={styles.closeBtnText}>Fermer</Text>
              </TouchableOpacity>
            </View>

            {unreadNotificationsCount > 0 && (
              <TouchableOpacity style={styles.markAllReadBtn} onPress={handleMarkAllNotificationsRead}>
                <Text style={styles.markAllReadText}>Tout marquer comme lu ✓</Text>
              </TouchableOpacity>
            )}

            <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1, padding: 16 }}>
              {notifications.length === 0 ? (
                <Text style={styles.noResultsText}>Aucune notification récente.</Text>
              ) : (
                notifications.map((n) => (
                  <TouchableOpacity
                    key={n.id}
                    style={[styles.notifItem, !n.isRead && styles.notifItemUnread]}
                    activeOpacity={0.7}
                    onPress={() => handleNotificationPress(n)}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <Text style={[styles.notifItemTitle, { flex: 1 }]}>{n.title}</Text>
                      {!n.isRead && (
                        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#2563EB', marginTop: 4, marginLeft: 8 }} />
                      )}
                    </View>
                    <Text style={styles.notifItemMessage}>{n.body || n.message}</Text>
                    {n.metadata?.taskTitle ? (
                      <Text style={{ fontSize: 11, color: '#2563EB', marginTop: 4, fontWeight: '600' }}>
                        Mission : {n.metadata.taskTitle}
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                      <Text style={styles.notifItemDate}>
                        {n.createdAt
                          ? new Date(n.createdAt).toLocaleString('fr-CA', {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : ''}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#2563EB', fontWeight: '700' }}>
                        {n.metadata?.entityType === 'task' || n.metadata?.taskId ? 'Voir la mission →' : 'Ouvrir →'}
                      </Text>
                    </View>
                  </TouchableOpacity>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  topHeader: {
    height: 54,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderColor: '#F1F5F9',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarWrapper: {
    position: 'relative',
  },
  avatarCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitials: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  onlineBadge: {
    position: 'absolute',
    bottom: -1,
    right: -1,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: '#10B981',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  iconCircleButton: {
    padding: 4,
  },
  headerIcon: {
    fontSize: 16,
  },
  centerLogo: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  yoobicY: {
    fontSize: 26,
    fontWeight: '900',
    color: '#2563EB',
    fontStyle: 'italic',
    transform: [{ scaleY: 1.1 }],
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  headerActionBtn: {
    padding: 2,
    position: 'relative',
  },
  headerActionIcon: {
    fontSize: 17,
  },
  notifBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    backgroundColor: '#EF4444',
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notifBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: 'bold',
  },
  offlineBanner: {
    backgroundColor: '#FEF3C7',
    paddingVertical: 6,
    paddingHorizontal: 12,
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#FDE68A',
  },
  offlineBannerText: {
    color: '#B45309',
    fontSize: 12,
    fontWeight: '600',
  },
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  greetingSection: {
    marginBottom: 14,
  },
  greetingText: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  orgSubtitle: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 2,
    fontWeight: '500',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#EEF2F6',
    shadowColor: '#64748B',
    shadowOpacity: 0.04,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 6,
    elevation: 1,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#1E293B',
  },
  seeAllText: {
    fontSize: 12,
    color: '#2563EB',
    fontWeight: '600',
  },
  menuDots: {
    fontSize: 16,
    color: '#64748B',
    paddingHorizontal: 4,
  },
  donutWrapper: {
    alignItems: 'center',
    marginVertical: 10,
  },
  donutDateHeader: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F172A',
    marginBottom: 12,
  },
  donutCircle: {
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 14,
    borderColor: '#E2E8F0',
    borderTopColor: '#2563EB',
    borderRightColor: '#10B981',
    alignItems: 'center',
    justifyContent: 'center',
  },
  donutInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  donutStatGray: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '500',
  },
  donutStatYellow: {
    fontSize: 11,
    color: '#D97706',
    fontWeight: '600',
    marginVertical: 2,
  },
  donutStatGreen: {
    fontSize: 11,
    color: '#10B981',
    fontWeight: '500',
  },
  redAlertBanner: {
    backgroundColor: '#FEE2E2',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 14,
    marginBottom: 10,
  },
  redAlertText: {
    color: '#DC2626',
    fontWeight: 'bold',
    fontSize: 14,
  },
  actionsPillRow: {
    flexDirection: 'row',
    gap: 10,
  },
  greenPill: {
    flex: 1,
    backgroundColor: '#ECFDF5',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  greenPillText: {
    color: '#059669',
    fontWeight: 'bold',
    fontSize: 13,
  },
  bluePill: {
    flex: 1,
    backgroundColor: '#EFF6FF',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  bluePillText: {
    color: '#2563EB',
    fontWeight: 'bold',
    fontSize: 13,
  },
  overdueBigBox: {
    backgroundColor: '#FEF2F2',
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#FEE2E2',
  },
  alarmIcon: {
    fontSize: 22,
    marginBottom: 4,
  },
  overdueBigNumber: {
    fontSize: 38,
    fontWeight: '900',
    color: '#EF4444',
    marginVertical: 2,
  },
  overdueLabel: {
    fontSize: 12,
    color: '#DC2626',
    fontWeight: '600',
    textAlign: 'center',
  },
  titleWithBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  newBadge: {
    backgroundColor: '#E0E7FF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  newBadgeText: {
    color: '#4F46E5',
    fontSize: 10,
    fontWeight: 'bold',
  },
  activityTodayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
  },
  activityPillsCol: {
    flex: 1,
    gap: 10,
  },
  pillOverdue: {
    backgroundColor: '#FEE2E2',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    gap: 8,
  },
  pillOverdueIcon: {
    fontSize: 15,
  },
  pillOverdueText: {
    color: '#DC2626',
    fontWeight: 'bold',
    fontSize: 13,
  },
  pillTodo: {
    backgroundColor: '#EFF6FF',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    gap: 8,
  },
  pillTodoIcon: {
    fontSize: 15,
  },
  pillTodoText: {
    color: '#2563EB',
    fontWeight: 'bold',
    fontSize: 13,
  },
  gaugeContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  gaugeCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 6,
    borderColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gaugePercent: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  gaugeLabel: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 4,
    fontWeight: '500',
  },
  siteItem: {
    paddingVertical: 8,
  },
  siteTopRow: {
    flexDirection: 'row',
    gap: 10,
  },
  siteThumbPlaceholder: {
    width: 44,
    height: 44,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  siteThumbText: {
    fontSize: 20,
  },
  siteMeta: {
    flex: 1,
  },
  siteTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  siteName: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  siteDistance: {
    fontSize: 11,
    color: '#2563EB',
    fontWeight: '700',
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  siteAddress: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  siteLastVisit: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 2,
  },
  siteMetricsGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginTop: 10,
  },
  metricCol: {
    alignItems: 'center',
  },
  metricLabel: {
    fontSize: 10,
    color: '#64748B',
    marginBottom: 2,
  },
  metricVal: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  divider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginVertical: 12,
  },
  emptyStoreBox: {
    padding: 20,
    alignItems: 'center',
  },
  emptyStoreText: {
    color: '#94A3B8',
    fontSize: 13,
  },
  communityRow: {
    flexDirection: 'row',
    gap: 16,
    paddingVertical: 4,
  },
  communityCircleItem: {
    alignItems: 'center',
    width: 76,
  },
  communityIconBox: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
    borderWidth: 1,
    borderColor: '#DBEAFE',
  },
  communityEmoji: {
    fontSize: 24,
  },
  communityTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
    textAlign: 'center',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  searchModalContent: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    height: '85%',
  },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  searchModalInput: {
    flex: 1,
    backgroundColor: '#F1F5F9',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0F172A',
  },
  closeBtn: {
    padding: 6,
  },
  closeBtnText: {
    color: '#2563EB',
    fontWeight: '700',
    fontSize: 13,
  },
  noResultsText: {
    textAlign: 'center',
    color: '#94A3B8',
    marginTop: 40,
    fontSize: 13,
  },
  searchGroup: {
    marginBottom: 20,
  },
  searchGroupTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#64748B',
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  searchResultItem: {
    backgroundColor: '#F8FAFC',
    padding: 12,
    borderRadius: 8,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  searchResultItemTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#0F172A',
    marginBottom: 2,
  },
  searchResultItemSub: {
    fontSize: 11,
    color: '#64748B',
  },
  notifHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
  },
  notifTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  markAllReadBtn: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
  },
  markAllReadText: {
    fontSize: 12,
    color: '#2563EB',
    fontWeight: '600',
  },
  notifItem: {
    backgroundColor: '#F8FAFC',
    padding: 12,
    borderRadius: 8,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  notifItemUnread: {
    borderColor: '#2563EB',
    backgroundColor: '#EFF6FF',
  },
  notifItemTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#0F172A',
    marginBottom: 2,
  },
  notifItemMessage: {
    fontSize: 12,
    color: '#475569',
    marginBottom: 4,
  },
  notifItemDate: {
    fontSize: 10,
    color: '#94A3B8',
  },

  calOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'flex-end',
  },
  calSheet: {
    backgroundColor: '#F8FAFC',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '88%',
    minHeight: '55%',
    paddingTop: 8,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  calHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    marginBottom: 12,
  },
  calTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0F172A',
  },
  calSubtitle: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
    textTransform: 'capitalize',
  },
  calCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  calCloseText: {
    fontSize: 16,
    color: '#475569',
    fontWeight: '700',
  },
  calStatsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
  },
  calStatChip: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  calStatNum: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  calStatLabel: {
    fontSize: 10,
    color: '#64748B',
    marginTop: 2,
    fontWeight: '600',
  },
  calEmpty: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
  },
  calEmptyEmoji: { fontSize: 40, marginBottom: 12 },
  calEmptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 6,
  },
  calEmptyText: {
    fontSize: 13,
    color: '#94A3B8',
    textAlign: 'center',
    lineHeight: 18,
  },
  calDayBlock: {
    marginBottom: 18,
  },
  calDayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    gap: 8,
  },
  calDayDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#2563EB',
  },
  calDayLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    textTransform: 'capitalize',
  },
  calDayBadge: {
    backgroundColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  calDayBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  calCard: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOpacity: 0.04,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  calCardOverdue: {
    borderColor: '#FECACA',
    backgroundColor: '#FFF7F7',
  },
  calCardLeft: {
    width: 56,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    borderRightWidth: 1,
    borderRightColor: '#F1F5F9',
    paddingRight: 8,
  },
  calCardTime: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
  },
  calOverdueTag: {
    marginTop: 4,
    fontSize: 9,
    fontWeight: '800',
    color: '#DC2626',
    textTransform: 'uppercase',
  },
  calCardBody: {
    flex: 1,
  },
  calCardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 4,
  },
  calCardStore: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 8,
  },
  calCardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  calStatusPill: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  calStatusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  calOpenLink: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563EB',
  },

});
