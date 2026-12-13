// 前端类型以 Wails bindings 为唯一来源：与后端重复的结构只做 re-export，
// 不再手写维护，避免出现实现与声明漂移。
import type {
  Word,
  Tag,
  ImportResult,
  DailyReview,
  LearningStats,
  GradeCount,
  LevelCount,
  TypingDayStat,
  ExtendedStats,
  FavoriteClip,
  FavoriteTag,
  DictAddResult,
} from '../../bindings/aling-go/internal/study/models'
import type { DictTag, DictWord } from '../../bindings/aling-go/internal/dict/models'
import type {
  SubtitleItem,
  WhisperModelInfo,
  WhisperDownloadProgress,
  WhisperStatus,
  RecentEntry,
  HistoryEntry,
  HistoryUpsertInput,
  ResolvedMedia,
  LibraryFile,
  Folder,
  LibraryData,
  LibraryImportResult,
  ArticleCategory,
  ArticleItem,
  TypingProgress,
  TypingRecord,
  Feed,
  FeedEpisode,
  SubtitleCue,
  PlatformSubtitlesResult,
  ActionResult,
  FeedListResult,
  FeedEpisodesResult,
  EpisodeDownloadResult,
  BiliStreamResult,
  BiliQRLoginResult,
  PodcastTranscribeResult,
  WarmAudioResult,
  RSSConvertResult,
  CacheEntry,
  CacheStats,
  CacheClearResult,
  PDFDocument,
  PDFDocumentSummary,
  PDFImportResult,
  PDFLoadResult,
  PDFSentence,
  PDFFileResult,
  WebArticle,
  WebArticleBlock,
  WebArticleRun,
  WebArticleSentence,
  WebArticleSaveResult,
  SubtitleTranslateResult,
} from '../../bindings/aling-go/internal/content/models'
import type {
  AIChatMessage,
  AIChatRequest,
  AIConfig,
  AIConfigView,
  AIExplainResult,
  AIModelListResult,
  AIStreamResult,
  AITestResult,
  ExtractVocabResult,
  BackupResult,
  BackupStatus,
  UpdateInfo,
  UpdateResult,
  UpdateState,
} from '../../bindings/aling-go/internal/system/models'
import type {
  EngineStatus,
  InstallProgress,
  InstallResult,
  SynthesizeResult,
  Voice,
} from '../../bindings/aling-go/internal/tts/models'
import type { LANStatus, Result as LANResult } from '../../bindings/aling-go/internal/lan/models'

export type {
  Word,
  Tag,
  ImportResult,
  DailyReview,
  LearningStats,
  GradeCount,
  LevelCount,
  TypingDayStat,
  ExtendedStats,
  FavoriteClip,
  FavoriteTag,
  DictAddResult,
  DictTag,
  DictWord,
  SubtitleItem,
  WhisperModelInfo,
  WhisperDownloadProgress,
  WhisperStatus,
  RecentEntry,
  HistoryEntry,
  HistoryUpsertInput,
  ResolvedMedia,
  LibraryFile,
  Folder,
  LibraryData,
  LibraryImportResult,
  ArticleCategory,
  ArticleItem,
  TypingProgress,
  TypingRecord,
  Feed,
  FeedEpisode,
  SubtitleCue,
  PlatformSubtitlesResult,
  ActionResult,
  FeedListResult,
  FeedEpisodesResult,
  EpisodeDownloadResult,
  BiliStreamResult,
  BiliQRLoginResult,
  PodcastTranscribeResult,
  WarmAudioResult,
  RSSConvertResult,
  CacheEntry,
  CacheStats,
  CacheClearResult,
  PDFDocument,
  PDFDocumentSummary,
  PDFImportResult,
  PDFLoadResult,
  PDFSentence,
  PDFFileResult,
  WebArticle,
  WebArticleBlock,
  WebArticleRun,
  WebArticleSentence,
  WebArticleSaveResult,
  AIChatMessage,
  AIChatRequest,
  AIConfig,
  AIConfigView,
  AIExplainResult,
  AIModelListResult,
  AIStreamResult,
  AITestResult,
  ExtractVocabResult,
  BackupResult,
  BackupStatus,
  UpdateInfo,
  UpdateResult,
  UpdateState,
  EngineStatus,
  InstallProgress,
  InstallResult,
  SynthesizeResult,
  Voice,
}

// 旧代码沿用的命名，语义与 bindings 一致
export type PlatformSubtitleCue = SubtitleCue
export type PlatformSubtitleResult = PlatformSubtitlesResult
export type FeedActionResult = ActionResult

/** whisper 分段识别的阶段与性能指标，随 progress 事件下发 */
export interface WhisperMetrics {
  /** loading / first / streaming */
  stage: string
  /** 首批字幕延迟（毫秒），0 表示尚未产出 */
  firstSegmentDelay: number
  audioPrepareMs: number
  windowRecognizeMs: number
  /** 实时倍率：>1 表示快于实时 */
  realtimeRate: number
  /** 播放头超过已识别截止点的秒数 */
  lagSeconds: number
  /** 已识别到的媒体时间点（秒） */
  recognizedUntil: number
  cacheHits: number
  cacheMisses: number
}

/** whisper:progress 事件载荷，不属于 Wails 生成模型 */
export interface WhisperProgress {
  progress: number
  status: string
  /** 对应字幕事件 key；空字符串表示老版本后端，不做过滤 */
  key?: string
  /** 分段识别才携带；整文件/平台转录无此字段 */
  metrics?: WhisperMetrics
}

/** whisper:segments 事件载荷：后端 stdout 解析到的增量字幕 */
export interface WhisperSegmentsEvent {
  key: string
  items: SubtitleItem[]
  /** 为 true 时丢弃该 key 已接收的增量（如 GPU 失败后改用 CPU 重试） */
  reset?: boolean
}

/** 新增收藏片段时前端提供的字段，其余字段由后端按默认值补齐 */
export type FavoriteAddInput = Pick<
  FavoriteClip,
  'filePath' | 'startTime' | 'endTime' | 'text' | 'tagId' | 'word'
>

export interface ElectronAPI {
  openFile: (filters?: string | { name: string; extensions: string[] }[]) => Promise<string>
  saveFile: (defaultName: string) => Promise<string>
  openSubtitle: () => Promise<string>
  readTextFile: (path: string) => Promise<string>
  writeTextFile: (path: string, content: string) => Promise<void>

  dbWordsList: () => Promise<Word[]>
  dbWordsAdd: (word: Omit<Word, 'id' | 'created_at' | 'updated_at'>) => Promise<number>
  dbWordsUpdate: (id: number, data: Partial<Word>) => Promise<void>
  dbWordsDelete: (id: number) => Promise<void>
  dbWordsDeleteBatch: (ids: number[]) => Promise<void>
  dbWordsGetReview: () => Promise<Word[]>
  dbWordsGetReviewCount: () => Promise<number>
  dbWordsSearch: (query: string) => Promise<Word[]>

  dbTagsList: () => Promise<Tag[]>
  dbTagsAdd: (name: string, color: string) => Promise<number>
  dbTagsDelete: (id: number) => Promise<void>

  dbExport: () => Promise<string>
  dbImport: (jsonData: string) => Promise<ImportResult>
  dbClear: () => Promise<void>

  logReview: (wordID: number, quality: number) => Promise<void>
  learningStats: () => Promise<LearningStats>
  extendedStats: () => Promise<ExtendedStats>

  whisperTranscribe: (filePath: string) => Promise<SubtitleItem[]>
  /** 整份字幕翻译成中文，结果里带回双语字幕 */
  translateSubtitles: (
    sourceKind: string,
    sourceKey: string,
    subtitles: SubtitleItem[],
  ) => Promise<SubtitleTranslateResult>
  /** 只翻译 [fromTime, fromTime+windowSeconds) 窗口内的字幕，供边播边翻 */
  translateSubtitlesRange: (
    sourceKind: string,
    sourceKey: string,
    subtitles: SubtitleItem[],
    fromTime: number,
    windowSeconds: number,
  ) => Promise<SubtitleTranslateResult>
  /** 带播放头位置的分段转录：优先识别播放头附近窗口 */
  whisperTranscribeAt: (filePath: string, playPosition: number) => Promise<SubtitleItem[]>
  /** 显式覆盖：忽略窗口缓存重新转录 */
  whisperRetranscribe: (filePath: string, playPosition: number) => Promise<SubtitleItem[]>
  setTranscriptionPaused: (key: string, paused: boolean) => Promise<void>
  cancelTranscription: (key: string) => Promise<void>
  whisperStatus: () => Promise<WhisperStatus>
  downloadWhisperModel: (modelName: string) => Promise<void>
  cancelWhisperDownload: () => Promise<void>
  setWhisperModel: (name: string) => Promise<void>
  listWhisperModels: () => Promise<WhisperModelInfo[]>
  getWhisperLang: () => Promise<string>
  setWhisperLang: (lang: string) => Promise<void>
  onWhisperProgress: (callback: (data: WhisperProgress) => void) => () => void
  onWhisperSegments: (callback: (data: WhisperSegmentsEvent) => void) => () => void
  onDownloadProgress: (callback: (pct: number) => void) => () => void
  getDownloadProgress: () => Promise<WhisperDownloadProgress | null>

  recentList: () => Promise<RecentEntry[]>
  recentAdd: (filePath: string) => Promise<RecentEntry[]>
  recentGetPosition: (filePath: string) => Promise<number>
  recentUpdatePosition: (filePath: string, position: number) => Promise<void>

  historyUpsert: (entry: HistoryUpsertInput) => Promise<HistoryEntry>
  historyUpdatePosition: (mediaKey: string, position: number, duration: number) => Promise<void>
  historyList: (kind: string, limit: number, offset: number) => Promise<HistoryEntry[]>
  historyContinueLearning: (limit: number) => Promise<HistoryEntry[]>
  historyGet: (mediaKey: string) => Promise<HistoryEntry>
  historyDelete: (mediaKey: string) => Promise<void>
  historyClear: () => Promise<void>
  cacheSubtitles: (filePath: string, subtitles: SubtitleItem[]) => Promise<void>
  getCachedSubtitles: (filePath: string) => Promise<SubtitleItem[] | null>
  getWaveformData: (filePath: string) => Promise<number[]>
  // 把内置播放器不支持的容器转成可播格式，返回转换后的本地路径
  transcodeForPlayback: (filePath: string) => Promise<string>

  getPlatform: () => Promise<string>
  getVersion: () => Promise<string>
  getMediaPort: () => Promise<number>
  resolveMediaURL: (url: string) => Promise<ResolvedMedia>

  // Dictionary
  dbDictTags: () => Promise<DictTag[]>
  dbDictWords: (tag: string) => Promise<DictWord[]>
  dbDictAddToWordList: (words: DictWord[]) => Promise<DictAddResult>
  dbDictSaveProgress: (tag: string, index: number) => Promise<void>
  dbDictGetProgress: (tag: string) => Promise<number>
  dbDictLookup: (word: string) => Promise<DictWord | null>
  dbDictSearch: (query: string, limit?: number) => Promise<DictWord[]>

  libraryList: () => Promise<LibraryData>
  libraryImport: (category: string, folderId: string) => Promise<LibraryImportResult>
  libraryImportPaths: (paths: string[], folderId: string) => Promise<LibraryImportResult>
  libraryRemove: (paths: string[]) => Promise<LibraryFile[]>
  libraryRename: (path: string, newName: string) => Promise<LibraryData>
  libraryMove: (paths: string[], folderId: string) => Promise<LibraryFile[]>
  folderCreate: (name: string, parentId: string) => Promise<Folder[]>
  folderDelete: (id: string) => Promise<Folder[]>
  folderRename: (id: string, name: string) => Promise<Folder[]>

  // PDF 精听
  pdfImport: (path: string) => Promise<PDFImportResult>
  pdfList: () => Promise<PDFDocumentSummary[]>
  pdfLoad: (path: string) => Promise<PDFLoadResult>
  pdfReadFile: (path: string) => Promise<PDFFileResult>
  pdfRemove: (path: string) => Promise<void>
  pdfUpdateProgress: (path: string, sentenceIndex: number) => Promise<void>

  // 网页精读
  webArticleLoad: (url: string) => Promise<WebArticle>
  webArticleSave: (url: string) => Promise<WebArticleSaveResult>
  webArticleLoadFile: (path: string) => Promise<WebArticle>

  // TTS
  ttsSynthesize: (text: string, voice: string) => Promise<SynthesizeResult>
  ttsStatus: () => Promise<EngineStatus>
  installLocalTTS: (voice: string) => Promise<InstallResult>
  ttsOnInstallProgress: (cb: (data: InstallProgress) => void) => () => void

  openExternal: (path: string) => Promise<void>

  // Articles
  getCategories: () => Promise<ArticleCategory[]>
  getArticles: (categoryEnName: string) => Promise<ArticleItem[]>
  getArticle: (id: number) => Promise<ArticleItem | null>
  getTypingProgress: (articleId: number, mode: string) => Promise<TypingProgress | null>
  saveTypingProgress: (progress: Omit<TypingProgress, 'updatedAt'>) => Promise<void>
  getTypingRecords: (articleId: number) => Promise<TypingRecord[]>
  saveTypingRecord: (record: Omit<TypingRecord, 'id' | 'createdAt'>) => Promise<void>
  getAllTypingProgress: () => Promise<TypingProgress[]>
  addWordsBatch: (
    words: (Pick<Word, 'word' | 'definition' | 'phonetic'> &
      Partial<
        Pick<
          Word,
          'example' | 'tags' | 'level' | 'next_review' | 'repetitions' | 'efactor' | 'interval'
        >
      >)[],
  ) => Promise<number>

  // Podcast feeds
  feedList: () => Promise<FeedListResult>
  feedAdd: (url: string) => Promise<ActionResult>
  feedRemove: (id: number, deleteDownloads: boolean) => Promise<ActionResult>
  feedRefresh: (id: number) => Promise<ActionResult>
  feedEpisodes: (id: number, limit: number, offset: number) => Promise<FeedEpisodesResult>
  episodeDownload: (id: number) => Promise<EpisodeDownloadResult>
  feedGetProxy: () => Promise<string>
  feedSetProxy: (proxy: string) => Promise<ActionResult>
  feedGetBilibiliCookie: () => Promise<string>
  feedSetBilibiliCookie: (cookie: string) => Promise<ActionResult>
  getBilibiliStream: (bvid: string, cid?: number) => Promise<BiliStreamResult>
  feedStartBilibiliQRLogin: () => Promise<BiliQRLoginResult>
  feedPollBilibiliQRLogin: (key: string) => Promise<BiliQRLoginResult>
  feedOnProgress: (cb: (data: { episodeId: number; pct: number }) => void) => () => void

  // Platform helpers (YouTube / Bilibili)
  platformConvertToRSS: (url: string) => Promise<RSSConvertResult>
  platformGetRSSHubURL: () => Promise<string>
  platformSetRSSHubURL: (u: string) => Promise<ActionResult>
  platformGetSubtitles: (episodeId: number) => Promise<PlatformSubtitlesResult>
  platformGetSubtitlesBySource: (
    sourceKind: string,
    videoID: string,
  ) => Promise<PlatformSubtitlesResult>
  platformTranscribeBySource: (
    sourceKind: string,
    videoID: string,
    force: boolean,
  ) => Promise<PlatformSubtitlesResult>
  platformWarmAudio: (sourceKind: string, videoID: string) => Promise<WarmAudioResult>
  platformTranscribePodcast: (episodeId: number, force: boolean) => Promise<PodcastTranscribeResult>

  // Favorites
  favoriteList: (tagId: number) => Promise<FavoriteClip[]>
  favoriteAdd: (clip: FavoriteAddInput) => Promise<number>
  favoriteDelete: (id: number) => Promise<void>
  favoriteUpdateTag: (id: number, tagId: number) => Promise<void>
  favoriteReview: (id: number, rating: number) => Promise<void>
  favoriteTagsList: () => Promise<FavoriteTag[]>
  favoriteTagAdd: (name: string) => Promise<number>
  favoriteTagDelete: (id: number) => Promise<void>

  // AI
  aiGetConfig: () => Promise<AIConfigView>
  aiSetConfig: (cfg: AIConfig) => Promise<ActionResult>
  /** 从 OpenAI 兼容的 /models 端点拉取可用模型列表 */
  aiListModels: (cfg: AIConfig) => Promise<AIModelListResult>
  aiTest: () => Promise<AITestResult>
  /** 批量把英文句子翻译成中文，返回与输入等长、顺序对应的译文 */
  aiTranslateBatch: (texts: string[]) => Promise<string[]>
  /** 批量抽取英文句子中的生词、专题术语与常用表达，返回按 category/level 分组的清单 */
  aiExtractVocab: (texts: string[]) => Promise<ExtractVocabResult>
  aiTranslateStream: (text: string, context: string, reqId: string) => Promise<AIStreamResult>
  aiExplain: (text: string, context: string) => Promise<AIExplainResult>
  aiChatStream: (req: AIChatRequest, reqId: string) => Promise<AIStreamResult>
  aiOnChunk: (cb: (data: { reqId: string; delta: string }) => void) => () => void
  aiOnDone: (cb: (data: { reqId: string; text?: string; error?: string }) => void) => () => void
  aiOnChatChunk: (cb: (data: { reqId: string; delta: string }) => void) => () => void
  aiOnChatDone: (cb: (data: { reqId: string; text?: string; error?: string }) => void) => () => void

  // Backup
  backupNow: () => Promise<BackupResult>
  getBackupStatus: () => Promise<BackupStatus>

  // Cache
  cacheStats: () => Promise<CacheStats>
  clearCache: (kind: string) => Promise<CacheClearResult>
  clearAllCaches: () => Promise<CacheClearResult>

  // Updater
  checkUpdate: () => Promise<UpdateInfo>
  getUpdateState: () => Promise<UpdateState>
  downloadUpdate: () => Promise<UpdateResult>
  applyUpdate: () => Promise<UpdateResult>
  updateOnProgress: (cb: (pct: number) => void) => () => void

  // 手机访问（PWA）
  lanStatus: () => Promise<LANStatus>
  lanSetEnabled: (enabled: boolean) => Promise<LANResult>
  lanSetUseHTTPS: (use: boolean) => Promise<LANResult>
  lanSetPort: (port: number) => Promise<LANResult>
  lanSetPublicURL: (url: string) => Promise<LANResult>
  lanSetCertPaths: (certFile: string, keyFile: string) => Promise<LANResult>
  lanRegenerateCode: () => Promise<LANResult>
  lanSetAccessCode: (code: string) => Promise<LANResult>
  lanGetAccessCode: () => Promise<string>
}

declare global {
  interface Window {
    api: ElectronAPI
    runtime: {
      EventsOn: (event: string, callback: (...args: any[]) => void) => void
      EventsOff: (event: string, ...additionalArgs: string[]) => void
    }
  }
}
