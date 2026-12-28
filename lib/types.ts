export interface Word { start: number; end: number; text: string }
export interface Line { start: number; end: number; text: string }
export interface Range { start: number; end: number }
/** Fractions of the source frame, 0..1. */
export interface Box { x: number; y: number; w: number; h: number }

export interface Source {
  url: string;
  title: string;
  channel: string;
  thumbnail?: string;
  duration?: number;
  views?: number;
  createdAt?: string;
  /** Set for Twitch VODs picked from the browser; unlocks the viewer-clip signal. */
  twitchVideoId?: string;
  twitchUserId?: string;
}

export interface Marker { at: number; views: number; title: string }

export interface Project {
  id: string;
  source: Source;
  target: number;
  /** Search the whole stream even when viewers have clipped plenty of it. */
  deep?: boolean;
  /** Chosen at the start: post every clip without review, this many times each. */
  post?: { times: number; mode: "rush" | "auto" };
  status: "queued" | "running" | "done" | "error";
  stage: string;
  progress: number | null;
  error?: string;
  log: string[];
  createdAt: number;
  /** Interest curve across the whole stream, 0..1. */
  heat?: number[];
  viewerClips?: number;
  /** Moments found but not tried yet, so more clips can be made later. */
  left?: number;
}

export type Layout = "split" | "focus" | "fit";
export interface Scores { hook: number; payoff: number; standalone: number; emotion: number; visual: number }

/** Everything needed to render a clip again without asking the model. Times are seconds into the section file. */
export interface EditPlan {
  start: number;
  end: number;
  cuts: boolean;
  layout: Layout;
  facecam: Box | null;
  focusX: number;
  punchIns: number[];
  emphasis: string[];
  words: Word[];
  credit: string;
}

export interface Stat { at: number; views: number; likes: number; watched: number | null }

export interface Clip {
  id: string;
  projectId: string;
  status: "rendering" | "ready" | "failed";
  error?: string;
  decision: "pending" | "approved" | "rejected";
  sourceStart: number;
  hook: string;
  title: string;
  description: string;
  hashtags: string[];
  reason: string;
  scores: Scores;
  score: number;
  duration: number;
  plan: EditPlan;
  sectionFile: string;
  version: number;
  createdAt: number;
  /** Set on repeat uploads: the clip this is another upload of. */
  copyOf?: string;
  /** Asked for by hand, so it goes up now instead of waiting for its slot. */
  rush?: boolean;
  /** Cleared for the posting schedule when its stream was started, whatever the main switch says. */
  auto?: boolean;
  tiktokTest?: { state: "running" | "needs-you" | "failed"; message: string };
  youtube?: {
    state: "uploading" | "posted" | "failed";
    videoId?: string;
    postedAt?: number;
    error?: string;
    latest?: Stat;
    /** Taken once, at the comparison age, so clips are judged like for like. */
    result?: Stat & { score: number };
  };
}

export interface Batch {
  id: string;
  number: number;
  createdAt: number;
  clipIds: string[];
  closed: boolean;
  winnerId?: string;
  tiktok?: { state: "waiting" | "posting" | "posted" | "needs-you" | "failed"; message?: string; at?: number };
}

export interface Settings {
  minScore: number;
  autoApprove: boolean;
  autoPost: boolean;
  perDay: number;
  rampUp: boolean;
  postFrom: number;
  postTo: number;
  batchSize: number;
  compareHours: number;
  tiktokAuto: boolean;
  accent: string;
  showCredit: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  minScore: 65,
  autoApprove: false,
  autoPost: false,
  perDay: 50,
  rampUp: true,
  postFrom: 9,
  postTo: 23,
  batchSize: 50,
  compareHours: 48,
  tiktokAuto: false,
  accent: "#FFD23F",
  showCredit: true,
};
