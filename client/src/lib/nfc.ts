type NdefRecord = { recordType: string; encoding?: string | null; data?: DataView }

type NdefReader = {
  scan(options: { signal: AbortSignal }): Promise<void>
  write(message: { records: { recordType: 'url'; data: string }[] }, options: { signal: AbortSignal }): Promise<void>
  onreading: ((event: { message: { records: NdefRecord[] } }) => void) | null
  onreadingerror: (() => void) | null
}

function createReader(): NdefReader {
  const Reader = (window as { NDEFReader?: new () => NdefReader }).NDEFReader
  if (!Reader) throw new Error('NFC is not available in this browser. Use Chrome on Android.')
  return new Reader()
}

export async function readTags(onText: (text: string) => void, onError: (message: string) => void, signal: AbortSignal) {
  const reader = createReader()
  reader.onreading = ({ message }) => {
    const record = message.records.find((candidate) => ['url', 'absolute-url', 'text'].includes(candidate.recordType))
    // Chrome reports a null encoding for URL records, which TextDecoder rejects.
    onText(record?.data ? new TextDecoder(record.encoding ?? 'utf-8').decode(record.data) : '')
  }
  reader.onreadingerror = () => onError('Could not read that tag. Try again.')
  await reader.scan({ signal })
}

export async function writeTag(url: string, signal: AbortSignal) {
  await createReader().write({ records: [{ recordType: 'url', data: url }] }, { signal })
}
