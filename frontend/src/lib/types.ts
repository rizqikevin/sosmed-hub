export type DateParts = {
  year: number
  month: number
  day: number
  dateKey: string
}
export type ScheduledLocal = DateParts & { timeKey: string; isoLocal?: string }

export type MediaAsset = {
  id: string
  originalName: string
  mimeType: string
  mediaKind: "image" | "video" | string
  sizeBytes: number
  width?: number | null
  height?: number | null
  durationSec?: number | null
  altText?: string
  usageCount: number
  url: string
  thumbnailUrl?: string | null
}

export type PostFormat = "auto" | "feed" | "carousel" | "stories"

export type Target = {
  id: string
  channelId?: string
  platform: string
  platformLabel?: string
  shortLabel?: string
  color?: string
  channelName?: string
  status: string
  scheduledLocal?: ScheduledLocal | null
  scheduledAt?: string | null
  publishedAt?: string | null
  effectiveCaption?: string
  captionOverride?: string | null
  titleOverride?: string | null
  firstCommentOverride?: string | null
  channelDefaultFirstComment?: string
  lastError?: string | null
  externalPostId?: string | null
  publishMode?: string
  postFormat?: PostFormat
  metrics?: {
    views: number
    likes: number
    comments: number
    saves: number
    shares: number
    notes?: string
    recordedAt?: string | null
  }
}

export type Post = {
  id: string
  title: string
  globalCaption: string
  sourceRef?: string
  isDemo?: boolean
  media?: MediaAsset[]
  firstComment?: string
  pillar?: string
  targets: Target[]
}

export type MetaAccount = { platform: string; id: string; name: string }
export type Analytics = {
  byStatus: Record<string, number>
  byPlatform: Array<{
    platform: string
    label: string
    color: string
    draft: number
    scheduled: number
    published: number
    failed: number
    views: number
    engagementRate: number | null
  }>
  next7Days: Array<{ dateKey: string; label: string; count: number }>
  totalViews: number
  overallEngagementRate: number | null
}
export type AuditLog = {
  id: string
  platform: string
  mode: string
  status: string
  payloadHash?: string
  message: string
  createdAt: string
  createdLocal?: ScheduledLocal | null
}
export type ImportBundle = {
  episodeName: string
  relFolder: string
  mediaCount: number
  hasCaption: boolean
  captionPreview?: string
}
export type ImportedBundle = {
  title: string
  caption: string
  sourceRef: string
  skipped: string[]
  media: MediaAsset[]
}
export type ChannelForm = {
  id: string | null
  platform: string
  name: string
  handle: string
  brandGroup: string
  connectionMode: string
  dailyCap: string
  envTokenKey: string
  accountExternalId: string
  webhookUrl: string
  defaultFirstComment: string
  dayOfWeek: string
  timeHhmm: string
}
export type MetricsForm = {
  targetId: string
  title: string
  channelName: string
  platform: string
  canSyncMeta: boolean
  views: string
  likes: string
  comments: string
  saves: string
  shares: string
  notes: string
  recordedAt: string | null
}
export type Bootstrap = {
  tzLabel: string
  tzOffsetMinutes: number
  livePublishEnabled: boolean
  aiSetupHint: string | null
  channels: Channel[]
  platforms: Platform[]
  posts: Post[]
  meta?: Record<string, { ready: boolean; callback: string }>
  runtime?: {
    metaGraphVersion?: string
    publicBaseUrlConfigured?: boolean
    webhookSecretConfigured?: boolean
    metaWebhookVerifyTokenConfigured?: boolean
    metaWebhookAppSecretConfigured?: boolean
    threadsWebhookVerifyTokenConfigured?: boolean
    threadsWebhookAppSecretConfigured?: boolean
  }
  nowLocal?: DateParts
}

export type QueueStatus = "draft" | "scheduled" | "failed" | "published"
export type CalendarMode = "month" | "week"
export type CalendarCell = DateParts & { inMonth: boolean }

export type AssistantItem = {
  date: string
  title: string
  caption: string
}

export type AssistantSource = {
  title: string
  url: string
}

export type AssistantRisk = "low" | "medium" | "high"

export type AssistantActionStatus =
  | "pending"
  | "blocked"
  | "executed"
  | "partial"
  | "failed"
  | "cancelled"
  | "expired"

export type AssistantActionPreviewItem = {
  label: string
  detail: string
  status?: string
}

export type AssistantActionPreview = {
  type: string
  title: string
  summary: string
  risk: AssistantRisk
  publishMode?: "dry_run" | "webhook" | "live" | string
  items: AssistantActionPreviewItem[]
  warnings: string[]
  blockedReason?: string
}

export type AssistantActionProposal = {
  actionId: string | null
  status: AssistantActionStatus
  risk: AssistantRisk
  summary: string
  previews: AssistantActionPreview[]
}

export type AssistantActionResultItem = {
  ok: boolean
  type: string
  message: string
  details?: string[]
  navigateTo?: string
}

export type AssistantActionOutcome = {
  actionId: string
  status: "executed" | "partial" | "failed" | "cancelled"
  summary: string
  results: AssistantActionResultItem[]
  alreadyExecuted?: boolean
}

export type AssistantMessage = {
  id: string
  role: "user" | "assistant"
  content: string
  createdAt: number
  planId?: string | null
  confirmed?: boolean
  sources?: AssistantSource[]
  items?: AssistantItem[]
  actionProposal?: AssistantActionProposal
  actionOutcome?: AssistantActionOutcome
}

export type AssistantHistoryEntry = {
  role: "user" | "assistant"
  content: string
}

export type AssistantSession = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: AssistantMessage[]
  planId: string | null
  planConfirmed: boolean
  planStale: boolean
}

export type ComposerOverride = {
  caption: string
  title: string
  firstComment: string
}

export type ComposerForm = {
  editingPostId: string | null
  isAiCarousel?: boolean
  targetIds: Record<string, string>
  title: string
  pillar: string
  caption: string
  firstComment: string
  aiPrompt: string
  aiTone: "personal" | "company"
  postFormat: PostFormat
  scheduledLocal: string
  channelIds: string[]
  mediaIds: string[]
  overrides: Record<string, ComposerOverride>
}

export type ComposerAction = "draft" | "next_slot" | "schedule" | "publish_now"

export type Platform = {
  id: string
  label: string
  shortLabel: string
  color: string
  captionLimit: number
  titleLimit: number
  preferredAspect: string
  requiresMedia: boolean
  hashtagLimit: number
  supportsFirstComment: boolean
  supportedFormats?: PostFormat[]
  maxCarouselItems?: number
}

export type Channel = {
  id: string
  name: string
  handle?: string
  brandGroup?: string
  platform: string
  platformLabel?: string
  shortLabel?: string
  active: boolean
  effectiveMode: string
  connectionMode?: string
  envTokenKey?: string
  tokenConfigured?: boolean
  effectiveReason?: string
  webhookUrl?: string
  accountExternalId?: string
  defaultFirstComment?: string
  dailyCap?: number
  counts?: {
    draft: number
    scheduled: number
    published: number
    failed: number
  }
  slots?: Array<{
    id: string
    dayOfWeek: number
    timeHhmm: string
    label?: string
    enabled: boolean
  }>
}

export type AutomationPlatform =
  | "all"
  | "ig_fb"
  | "instagram"
  | "facebook"
  | "threads"
export type AutomationMatchMode = "word" | "contains" | "exact" | "starts_with"

export type AutomationRule = {
  id: string
  name: string
  platform: AutomationPlatform
  channelId: string
  targetMediaId: string
  keywords: string[]
  matchMode: AutomationMatchMode
  topLevelOnly: boolean
  replyCommentEnabled: boolean
  replyCommentText: string
  dmEnabled: boolean
  dmText: string
  dmLinkUrl: string
  cooldownMinutes: number
  priority: number
  enabled: boolean
  hitCount: number
  createdAt: string
  updatedAt: string
}

export type AutomationRuleForm = {
  id: string | null
  name: string
  platform: AutomationPlatform
  channelId: string
  targetMediaId: string
  keywordsText: string
  matchMode: AutomationMatchMode
  topLevelOnly: boolean
  replyCommentEnabled: boolean
  replyCommentText: string
  dmEnabled: boolean
  dmText: string
  dmLinkUrl: string
  cooldownMinutes: string
  priority: string
  enabled: boolean
}

export type AutomationLog = {
  id: string
  ruleId: string | null
  ruleName: string
  channelId: string | null
  platform: "instagram" | "facebook" | "threads" | string
  commentId: string
  mediaId: string
  commenterId: string
  commenterName: string
  commentText: string
  matchedKeyword: string
  mode: "dry_run" | "live" | string
  source: "webhook" | "simulator" | string
  commentReplyStatus: "skipped" | "simulated" | "sent" | "failed" | string
  commentReplyText: string
  commentReplyId: string
  commentReplyError: string
  dmStatus: "skipped" | "simulated" | "sent" | "failed" | string
  dmText: string
  dmMessageId: string
  dmError: string
  createdAt: string
}

export type AutomationStatus = {
  livePublishEnabled: boolean
  verifyTokenConfigured: boolean
  appSecretConfigured: boolean
  webhookUrl: string
  threadsVerifyTokenConfigured?: boolean
  threadsAppSecretConfigured?: boolean
  threadsWebhookUrl?: string
  metaGraphVersion: string
  liveChannelsCount: number
  threadsLiveChannelsCount?: number
  stats: {
    rulesTotal: number
    rulesActive: number
    commentReplies: number
    dmSent: number
    failed: number
  }
}

export type AutomationSimResult = {
  status: "matched" | "no_match" | "ignored" | "duplicate" | "cooldown" | string
  reason?: string
  mode?: "dry_run" | "live" | string
  matchedKeyword?: string
  rule?: AutomationRule
  log?: AutomationLog
}

export type TemplateKind =
  | "caption"
  | "hook"
  | "cta"
  | "hashtags"
  | "first_comment"

export type ContentTemplate = {
  id: string
  kind: TemplateKind
  name: string
  niche: string
  platform: string
  content: string
  tags: string[]
  usageCount: number
  createdAt: string
  updatedAt: string
}

export type ContentTemplateForm = {
  id: string | null
  kind: TemplateKind
  name: string
  niche: string
  platform: string
  content: string
  tagsText: string
}

export type ShortLink = {
  id: string
  slug: string
  label: string
  niche: string
  targetUrl: string
  utmSource: string
  utmMedium: string
  utmCampaign: string
  utmContent: string
  finalUrl: string
  shortPath: string
  shortUrl: string
  clickCount: number
  lastClickedAt: string | null
  active: boolean
  createdAt: string
  updatedAt: string
}

export type ShortLinkForm = {
  id: string | null
  label: string
  slug: string
  niche: string
  targetUrl: string
  utmSource: string
  utmMedium: string
  utmCampaign: string
  utmContent: string
  active: boolean
}
