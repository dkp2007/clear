import { SUPPORTED_LANGUAGES, type ClearAnalysis, type LiveContext } from '../shared/schema';

export type DetailLevel = 'quick' | 'detailed';
export type ToneOption = 'friendly' | 'professional' | 'concise' | 'direct';
export type TextSize = 'compact' | 'default' | 'large';

export interface Preferences {
  language: (typeof SUPPORTED_LANGUAGES)[number];
  detail: DetailLevel;
  tone: ToneOption;
  textSize: TextSize;
  highContrast: boolean;
  reducedMotion: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  language: 'English',
  detail: 'detailed',
  tone: 'friendly',
  textSize: 'default',
  highContrast: false,
  reducedMotion: false,
};

export interface SelectedAttachment {
  name: string;
  sizeBytes: number;
  mimeType: string;
  base64Data: string;
  textPreview?: string;
  previewUrl?: string;
}

export interface ChatTurn {
  id: string;
  userText: string;
  imageName?: string;
  imagePreviewUrl?: string;
  analysis: ClearAnalysis;
  liveContext?: LiveContext;
  createdAt: string;
  completedActionIds: string[];
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: ChatTurn[];
}

export interface ApiErrorInfo {
  title: string;
  message: string;
}
