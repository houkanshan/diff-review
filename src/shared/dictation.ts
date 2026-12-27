export interface DictationStatus {
  host: string
  status: 'ready' | 'unsupported' | 'not-installed' | 'outdated' | 'not-running' | 'no-model' | 'preparing' | 'unavailable' | 'microphone'
}
