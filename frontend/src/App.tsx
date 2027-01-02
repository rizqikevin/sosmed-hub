import { useState } from "react"
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Image,
  Menu,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Sun,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useTheme } from "@/components/theme-provider"
import {
  CalendarGrid,
  ImporterBoard,
  AnalyticsBoard,
  AccountsBoard,
  MediaBoard,
  QueueBoard,
  navItems,
} from "@/components/dashboard-boards"
import { AppDialogs } from "@/components/app-dialogs"
import { CarouselBoard } from "@/components/carousel-board"
import { AssistantBoard } from "@/components/assistant-board"
import { AutomationsBoard } from "@/components/automations-board"
import { TemplatesBoard } from "@/components/templates-board"
import { useAssistant } from "@/hooks/use-assistant"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { useDashboard } from "@/hooks/use-dashboard"

export function App() {
  const {
    data,
    error,
    loading,
    mode,
    setMode,
    view,
    setView,
    importBundles,
    importBaseDir,
    importBusy,
    importError,
    accountBusy,
    channelDialogOpen,
    setChannelDialogOpen,
    channelForm,
    setChannelForm,
    accountError,
    metaAccounts,
    analytics,
    logs,
    media,
    templates,
    links,
    mediaSearch,
    setMediaSearch,
    mediaKindFilter,
    setMediaKindFilter,
    mediaBusy,
    mediaError,
    platformFilter,
    setPlatformFilter,
    queueSearch,
    setQueueSearch,
    queueChannelFilter,
    setQueueChannelFilter,
    queueStatusFilter,
    setQueueStatusFilter,
    queueBusyTargetId,
    queueError,
    queueNotice,
    calendar,
    todayKey,
    scheduledCount,
    usedPlatforms,
    filteredMedia,
    queueEntries,
    composerOpen,
    setComposerOpen,
    composerBusy,
    composerError,
    aiBusy,
    aiError,
    reschedulingTargetId,
    rescheduleError,
    composer,
    metricsDialogOpen,
    setMetricsDialogOpen,
    metricsForm,
    setMetricsForm,
    metricsSyncBusy,
    metricsSyncNotice,
    metricsSyncError,
    metricsSyncTargetId,
    metricsDialogNotice,
    metricsDialogError,
    activeChannels,
    platformMap,
    eventsByDate,
    posts,
    refresh,
    refreshTemplatesAndLinks,
    moveCalendar,
    goToday,
    openComposer,
    openComposerForPost,
    applyTemplateToComposer,
    appendLinkToComposer,
    updateComposer,
    generateComposerContent,
    rescheduleTarget,
    saveComposer,
    uploadMediaFiles,
    deleteMedia,
    toggleComposerMedia,
    moveComposerMedia,
    useMediaInComposer,
    scanImporter,
    loadImporterBundle,
    loadMetaAccounts,
    openChannelEditor,
    saveChannelForm,
    deleteChannel,
    addChannelSlot,
    deleteChannelSlot,
    openMetricsEditor,
    saveMetrics,
    syncTargetMetrics,
    syncAllMetrics,
    updateChannel,
    connectMetaAccount,
    disconnectMetaAccount,
    runSchedulerTick,
    runQueueAction,
    deleteQueueTarget,
    publishQueueTarget,
  } = useDashboard()
  const assistant = useAssistant(refresh)
  const { resolvedTheme, setTheme } = useTheme()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const toggleTheme = () =>
    setTheme(resolvedTheme === "dark" ? "light" : "dark")
  const themeToggleLabel =
    resolvedTheme === "dark" ? "Ganti ke mode terang" : "Ganti ke mode gelap"

  return (
    <div className="min-h-svh bg-background text-foreground">
      <aside className="fixed inset-y-0 left-0 hidden w-64 border-r bg-sidebar p-5 lg:flex lg:flex-col">
        <div className="flex items-center gap-3">
          <div className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground">
            <CalendarDays className="size-5" />
          </div>
          <div>
            <p className="font-semibold tracking-tight">SosmedHub</p>
            <p className="text-xs text-muted-foreground">
              {data?.tzLabel ?? "WIB"}
            </p>
          </div>
        </div>
        <Button
          className="mt-7 w-full justify-start gap-2"
          onClick={openComposer}
        >
          <Plus className="size-4" />
          Buat Postingan
        </Button>
        <nav className="mt-6 grid gap-1" aria-label="Navigasi utama">
          {navItems.map(({ view: target, label, icon: Icon }) => (
            <Button
              key={target}
              variant={view === target ? "secondary" : "ghost"}
              aria-current={view === target ? "page" : undefined}
              className="justify-start gap-3"
              onClick={() => {
                setView(target)
                if (target === "accounts") void loadMetaAccounts()
              }}
            >
              <Icon className="size-4" />
              {label}
              {target === "queue" && (
                <span className="ml-auto text-xs">{scheduledCount}</span>
              )}
            </Button>
          ))}
        </nav>
        <div className="mt-auto space-y-3 border-t pt-4">
          <Badge
            variant={data?.livePublishEnabled ? "destructive" : "secondary"}
          >
            {data?.livePublishEnabled ? "Live aktif" : "Simulasi Aman"}
          </Badge>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => {
                window.location.href = "/api/export?format=csv"
              }}
            >
              CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => {
                window.location.href = "/api/export?format=json"
              }}
            >
              JSON
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={themeToggleLabel}
              title={themeToggleLabel}
              onClick={toggleTheme}
            >
              {resolvedTheme === "dark" ? (
                <Sun className="size-4" />
              ) : (
                <Moon className="size-4" />
              )}
            </Button>
          </div>
        </div>
      </aside>

      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu navigasi"
        >
          <div
            className="fixed inset-0 bg-scrim"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="fixed inset-y-0 left-0 flex w-72 max-w-[82vw] flex-col border-r bg-sidebar p-5 shadow-xl">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground">
                  <CalendarDays className="size-5" />
                </div>
                <div>
                  <p className="font-semibold tracking-tight">SosmedHub</p>
                  <p className="text-xs text-muted-foreground">
                    {data?.tzLabel ?? "WIB"}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Tutup menu navigasi"
                onClick={() => setMobileNavOpen(false)}
              >
                <X className="size-5" />
              </Button>
            </div>
            <Button
              className="mt-7 w-full justify-start gap-2"
              onClick={() => {
                setMobileNavOpen(false)
                openComposer()
              }}
            >
              <Plus className="size-4" />
              Buat Postingan
            </Button>
            <nav className="mt-6 grid gap-1" aria-label="Navigasi mobile">
              {navItems.map(({ view: target, label, icon: Icon }) => (
                <Button
                  key={target}
                  variant={view === target ? "secondary" : "ghost"}
                  aria-current={view === target ? "page" : undefined}
                  className="justify-start gap-3"
                  onClick={() => {
                    setView(target)
                    setMobileNavOpen(false)
                    if (target === "accounts") void loadMetaAccounts()
                  }}
                >
                  <Icon className="size-4" />
                  {label}
                  {target === "queue" && (
                    <span className="ml-auto text-xs">{scheduledCount}</span>
                  )}
                </Button>
              ))}
            </nav>
            <div className="mt-auto space-y-3 border-t pt-4">
              <Badge
                variant={data?.livePublishEnabled ? "destructive" : "secondary"}
              >
                {data?.livePublishEnabled ? "Live aktif" : "Simulasi Aman"}
              </Badge>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => {
                    window.location.href = "/api/export?format=csv"
                  }}
                >
                  CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => {
                    window.location.href = "/api/export?format=json"
                  }}
                >
                  JSON
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={themeToggleLabel}
                  title={themeToggleLabel}
                  onClick={toggleTheme}
                >
                  {resolvedTheme === "dark" ? (
                    <Sun className="size-4" />
                  ) : (
                    <Moon className="size-4" />
                  )}
                </Button>
              </div>
            </div>
          </aside>
        </div>
      )}

      <main className="lg:pl-64">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b px-5 py-5 lg:px-8">
          <div className="flex items-start gap-3">
            <Button
              variant="outline"
              size="icon"
              className="mt-0.5 shrink-0 lg:hidden"
              aria-label="Buka menu navigasi"
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="size-5" />
            </Button>
            <div>
            <h1 className="text-xl font-semibold tracking-tight">
              {view === "calendar"
                ? "Kalender Konten"
                : view === "queue"
                  ? "Antrean & Draft"
                  : view === "media"
                    ? "Pustaka Media"
                    : view === "templates"
                      ? "Template & Link"
                      : view === "accounts"
                        ? "Akun & Integrasi"
                        : view === "analytics"
                          ? "Aktivitas & Metrik"
                          : view === "automations"
                            ? "Auto-Reply & DM"
                            : view === "assistant"
                              ? "Asisten AI"
                              : view === "carousel" ? "Carousel AI" : "Importer"}
            </h1>
            <p className="text-sm text-muted-foreground">
              {view === "calendar"
                ? `Jadwal lintas platform dalam zona waktu ${data?.tzLabel ?? "WIB"}`
                : view === "queue"
                  ? "Kelola draft, jadwal, kegagalan, dan postingan selesai."
                  : view === "media"
                    ? "Simpan, pratinjau, dan kelola aset konten."
                    : view === "templates"
                      ? "Kelola pustaka template per niche serta short link ber-UTM untuk campaign."
                      : view === "accounts"
                        ? "Atur channel, status koneksi, dan integrasi Meta."
                        : view === "analytics"
                          ? "Ringkasan aktual dari database lokal dan log audit publikasi."
                          : view === "automations"
                            ? "Balas komentar dan kirim DM otomatis untuk IG & FB, serta balasan publik untuk Threads."
                            : view === "assistant"
                              ? "Diskusikan ide, siapkan draft, dan jalankan shortcut proyek dengan konfirmasi."
                              : view === "carousel"
                                ? "Riset, susun slide, dan tinjau sebelum menyimpan draft."
                                : "Muat paket Siap Upload ke Composer."}
            </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={refresh} disabled={loading}>
              <RefreshCw
                className={
                  loading ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"
                }
              />
              Refresh
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setView("importer")
                void scanImporter()
              }}
              disabled={importBusy}
            >
              <Image className="size-4" />
              Impor Siap Upload
            </Button>
            <Button
              variant="outline"
              onClick={runSchedulerTick}
              disabled={queueBusyTargetId === "scheduler"}
            >
              <Play className="size-4" />
              {queueBusyTargetId === "scheduler"
                ? "Menjalankan…"
                : "Jalankan Antrean"}
            </Button>
            <Button onClick={openComposer}>
              <Plus className="size-4" />
              Buat Postingan
            </Button>
          </div>
        </header>

        <div className="space-y-6 p-5 lg:p-8">
          {error && (
            <Card className="border-destructive">
              <CardContent className="pt-6 text-destructive">
                {error}
              </CardContent>
            </Card>
          )}
          {queueError && view === "queue" && (
            <Card className="border-destructive">
              <CardContent className="pt-6 text-destructive">
                {queueError}
              </CardContent>
            </Card>
          )}
          {queueNotice && view === "queue" && (
            <Card className="border-border bg-muted/40">
              <CardContent className="pt-6 text-sm text-foreground" role="status">
                {queueNotice}
              </CardContent>
            </Card>
          )}
          {mediaError && view === "media" && (
            <Card className="border-destructive">
              <CardContent className="pt-6 text-destructive">
                {mediaError}
              </CardContent>
            </Card>
          )}
          {accountError && view === "accounts" && (
            <Card className="border-destructive">
              <CardContent className="pt-6 text-destructive">
                {accountError}
              </CardContent>
            </Card>
          )}
          {importError && view === "importer" && (
            <Card className="border-destructive">
              <CardContent className="pt-6 text-destructive">
                {importError}
              </CardContent>
            </Card>
          )}
          <CarouselBoard
            active={view === "carousel"}
            channels={data?.channels ?? []}
            media={media}
            onSaved={refresh}
            onQueue={() => {
              setQueueSearch("")
              setQueueChannelFilter("all")
              setQueueStatusFilter("draft")
              setView("queue")
            }}
          />
          {view === "carousel" ? null : view === "automations" ? (
            <AutomationsBoard
              channels={data?.channels ?? []}
              tzLabel={data?.tzLabel ?? "WIB"}
            />
          ) : view === "assistant" ? (
            <AssistantBoard
              assistant={assistant}
              tzLabel={data?.tzLabel ?? "WIB"}
              onNavigate={setView}
            />
          ) : view === "importer" ? (
            <ImporterBoard
              baseDir={importBaseDir}
              bundles={importBundles}
              busy={importBusy}
              onScan={scanImporter}
              onLoad={loadImporterBundle}
            />
          ) : view === "analytics" ? (
            <AnalyticsBoard
              analytics={analytics}
              logs={logs}
              tzLabel={data?.tzLabel ?? "WIB"}
              syncBusy={metricsSyncBusy}
              syncNotice={metricsSyncNotice}
              syncError={metricsSyncError}
              onSyncAll={syncAllMetrics}
              onRefresh={refresh}
            />
          ) : view === "accounts" ? (
            <AccountsBoard
              channels={data?.channels ?? []}
              meta={data?.meta ?? {}}
              runtime={data?.runtime}
              metaAccounts={metaAccounts}
              busy={accountBusy}
              onRefreshMeta={loadMetaAccounts}
              onToggle={(channel) =>
                updateChannel(channel.id, { active: !channel.active })
              }
              onDisconnect={disconnectMetaAccount}
              onConnect={connectMetaAccount}
              onAdd={openChannelEditor}
              onEdit={openChannelEditor}
              onDelete={deleteChannel}
              onDeleteSlot={deleteChannelSlot}
            />
          ) : view === "templates" ? (
            <TemplatesBoard
              templates={templates}
              links={links}
              platforms={data?.platforms ?? []}
              publicBaseUrlConfigured={Boolean(
                data?.runtime?.publicBaseUrlConfigured
              )}
              onRefresh={refreshTemplatesAndLinks}
              onUseTemplate={applyTemplateToComposer}
              onInsertLink={appendLinkToComposer}
            />
          ) : view === "media" ? (
            <MediaBoard
              media={filteredMedia}
              search={mediaSearch}
              kindFilter={mediaKindFilter}
              busy={mediaBusy}
              onSearch={setMediaSearch}
              onKindFilter={setMediaKindFilter}
              onUpload={uploadMediaFiles}
              onUse={useMediaInComposer}
              onDelete={deleteMedia}
            />
          ) : view === "queue" ? (
            <QueueBoard
              entries={queueEntries}
              channels={activeChannels}
              tzOffsetMinutes={data?.tzOffsetMinutes ?? 420}
              tzLabel={data?.tzLabel ?? "WIB"}
              search={queueSearch}
              channelFilter={queueChannelFilter}
              statusFilter={queueStatusFilter}
              busyTargetId={queueBusyTargetId}
              syncTargetId={metricsSyncTargetId}
              onSearch={setQueueSearch}
              onChannelFilter={setQueueChannelFilter}
              onStatusFilter={setQueueStatusFilter}
              onNew={openComposer}
              onEdit={openComposerForPost}
              onNextSlot={(targetId) =>
                runQueueAction(targetId, "/next-slot", "POST")
              }
              onRetry={(targetId) => runQueueAction(targetId, "/retry", "POST")}
              onPublish={publishQueueTarget}
              onDelete={deleteQueueTarget}
              onMetrics={openMetricsEditor}
              onSyncTarget={(targetId) => syncTargetMetrics(targetId)}
            />
          ) : (
            <Card>
              <CardHeader className="flex flex-wrap items-center justify-between gap-4 space-y-0">
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Periode sebelumnya"
                    onClick={() => moveCalendar(-1)}
                  >
                    <ChevronLeft />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Periode berikutnya"
                    onClick={() => moveCalendar(1)}
                  >
                    <ChevronRight />
                  </Button>
                  <Button variant="outline" onClick={goToday}>
                    Hari Ini
                  </Button>
                  <CardTitle className="ml-2">{calendar.label}</CardTitle>
                </div>
                <div
                  className="flex rounded-md border p-1"
                  role="group"
                  aria-label="Mode tampilan kalender"
                >
                  <Button
                    size="sm"
                    variant={mode === "month" ? "secondary" : "ghost"}
                    onClick={() => setMode("month")}
                  >
                    Bulan
                  </Button>
                  <Button
                    size="sm"
                    variant={mode === "week" ? "secondary" : "ghost"}
                    onClick={() => setMode("week")}
                  >
                    Minggu
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div
                  className="flex flex-wrap gap-2"
                  aria-label="Filter platform"
                >
                  <Button
                    size="sm"
                    variant={platformFilter === "all" ? "default" : "outline"}
                    onClick={() => setPlatformFilter("all")}
                  >
                    Semua
                  </Button>
                  {usedPlatforms.map((platformId) => {
                    const platform = platformMap.get(platformId)
                    return (
                      <Button
                        key={platformId}
                        size="sm"
                        variant={
                          platformFilter === platformId ? "default" : "outline"
                        }
                        onClick={() => setPlatformFilter(platformId)}
                      >
                        {platform?.shortLabel ?? platformId.toUpperCase()}{" "}
                        {platform?.label ?? platformId}
                      </Button>
                    )
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  Tarik jadwal ke tanggal lain untuk reschedule; klik event
                  untuk edit detail.
                </p>
                {rescheduleError && (
                  <p
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                    role="alert"
                  >
                    {rescheduleError}
                  </p>
                )}
                {loading && (
                  <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
                    Memuat kalender…
                  </div>
                )}
                {!loading && !error && posts.length === 0 && (
                  <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
                    <p className="font-medium text-foreground">
                      Kalender masih kosong, belum ada jadwal tersimpan.
                    </p>
                    <p className="mt-1">
                      Buat postingan pertama atau impor folder Siap Upload untuk
                      mulai menjadwalkan konten.
                    </p>
                  </div>
                )}
                {!loading && !error && (
                  <CalendarGrid
                    cells={calendar.cells}
                    todayKey={todayKey}
                    eventsByDate={eventsByDate}
                    platformMap={platformMap}
                    mode={mode}
                    onEventClick={openComposerForPost}
                    onReschedule={rescheduleTarget}
                    reschedulingTargetId={reschedulingTargetId}
                  />
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </main>

      <AppDialogs
        data={data}
        activeChannels={activeChannels}
        media={media}
        templates={templates}
        links={links}
        onApplyTemplate={applyTemplateToComposer}
        onAppendLink={appendLinkToComposer}
        onToggleMedia={toggleComposerMedia}
        onMoveMedia={moveComposerMedia}
        composerOpen={composerOpen}
        setComposerOpen={setComposerOpen}
        composer={composer}
        composerError={composerError}
        composerBusy={composerBusy}
        aiBusy={aiBusy}
        aiError={aiError}
        generateComposerContent={generateComposerContent}
        updateComposer={updateComposer}
        saveComposer={saveComposer}
        channelDialogOpen={channelDialogOpen}
        setChannelDialogOpen={setChannelDialogOpen}
        channelForm={channelForm}
        setChannelForm={setChannelForm}
        accountBusy={accountBusy}
        saveChannelForm={saveChannelForm}
        addChannelSlot={addChannelSlot}
        metricsDialogOpen={metricsDialogOpen}
        setMetricsDialogOpen={setMetricsDialogOpen}
        metricsForm={metricsForm}
        setMetricsForm={setMetricsForm}
        queueBusyTargetId={queueBusyTargetId}
        metricsSyncTargetId={metricsSyncTargetId}
        metricsDialogNotice={metricsDialogNotice}
        metricsDialogError={metricsDialogError}
        saveMetrics={saveMetrics}
        syncTargetMetrics={syncTargetMetrics}
      />
    </div>
  )
}

export default App
