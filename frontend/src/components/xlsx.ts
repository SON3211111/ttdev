// 표 하나짜리 엑셀 파일(.xlsx) 만들기(2026-12-29). 외부 라이브러리 없이 압축하지 않은 ZIP에 필요한 XML만 담는다.
// 받아서 바로 인쇄할 수 있게 A4 가로, 한 장 너비 맞춤, 장마다 제목 줄 반복, 쪽 번호를 넣는다.
export type SheetColumn = { name: string; width: number; date?: boolean }

// 엑셀이 읽지 못하는 제어 문자는 빼고 XML 글자를 바꾼다.
// eslint-disable-next-line no-control-regex
const xml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/\r\n?/g, '\n')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const letter = (index: number): string => (index >= 26 ? letter(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26)
const dateSerial = (date: string) => Math.round(Date.parse(date) / 86_400_000) + 25_569
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRelations = 'http://schemas.openxmlformats.org/package/2006/relationships'
const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'

/** rows의 칸은 모두 글자다(수식으로 실행되지 않는다). date 칸의 'YYYY-MM-DD'는 엑셀 날짜로 넣어 정렬·거르기가 된다. */
export function xlsxFile(title: string, note: string, columns: SheetColumn[], rows: string[][]) {
  const last = letter(columns.length - 1) + (rows.length + 1)
  const cell = (value: string, column: number, row: number, style: number) => {
    const at = letter(column) + row
    if (!value) return `<c r="${at}" s="${style}"/>`
    if (row > 1 && columns[column].date && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `<c r="${at}" s="3"><v>${dateSerial(value)}</v></c>`
    return `<c r="${at}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value.slice(0, 32_000))}</t></is></c>`
  }
  const line = (values: string[], row: number, style: number) => `<row r="${row}">${values.map((value, column) => cell(value, column, row, style)).join('')}</row>`
  // 머리글·바닥글에서 &는 명령 글자라 두 번 쓴다.
  const plain = (value: string) => xml(value.replace(/&/g, '&&'))
  const sheet = `${head}<worksheet xmlns="${main}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${last}"/>`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="16.5"/>'
    + `<cols>${columns.map(({ width }, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${line(columns.map(({ name }) => name), 1, 1)}${rows.map((row, index) => line(row, index + 2, 2)).join('')}</sheetData>`
    + `<autoFilter ref="A1:${last}"/><pageMargins left="0.4" right="0.4" top="0.7" bottom="0.6" header="0.3" footer="0.3"/>`
    + '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>'
    + `<headerFooter><oddHeader>&amp;L&amp;"-,Bold"${plain(title)}&amp;R${plain(note)}</oddHeader><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter></worksheet>`
  const border = '<border><left/><right/><top/><bottom/><diagonal/></border><border>' + ['left', 'right', 'top', 'bottom'].map(side => `<${side} style="thin"><color rgb="FFBFC7D1"/></${side}>`).join('') + '<diagonal/></border>'
  const format = (font: number, fill: number, number: number, align: string) =>
    `<xf numFmtId="${number}" fontId="${font}" fillId="${fill}" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${align}/></xf>`
  const styles = `${head}<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>`
    + '<fonts count="2"><font><sz val="10"/><name val="맑은 고딕"/></font><font><b/><sz val="10"/><name val="맑은 고딕"/></font></fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF7"/></patternFill></fill></fills>'
    + `<borders count="2">${border}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${format(1, 2, 0, 'horizontal="center" vertical="center"')}${format(0, 0, 0, 'vertical="center" wrapText="1"')}${format(0, 0, 164, 'horizontal="center" vertical="center"')}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  const sheetName = `'${title.replace(/'/g, "''")}'`
  return new Blob([zip({
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="${types}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${types}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="${packageRelations}"><Relationship Id="rId1" Type="${relations}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${relations}"><sheets><sheet name="${xml(title)}" sheetId="1" r:id="rId1"/></sheets>`
      + `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">${xml(sheetName)}!$A$1:$${letter(columns.length - 1)}$${rows.length + 1}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">${xml(sheetName)}!$1:$1</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="${packageRelations}"><Relationship Id="rId1" Type="${relations}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relations}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': sheet,
  })], { type: types + 'sheet' })
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value
})
const crc32 = (bytes: Uint8Array) => ~bytes.reduce((crc, byte) => crcTable[(crc ^ byte) & 255] ^ (crc >>> 8), -1) >>> 0

function zip(files: Record<string, string>) {
  const parts: Uint8Array<ArrayBuffer>[] = [], index: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  // [바이트 수, 값]을 차례로 적는다(ZIP은 작은 자리부터).
  const record = (fields: [size: 2 | 4, value: number][]) => {
    const bytes = new Uint8Array(fields.reduce((sum, [size]) => sum + size, 0)), view = new DataView(bytes.buffer)
    let at = 0
    for (const [size, value] of fields) { if (size === 2) view.setUint16(at, value, true); else view.setUint32(at, value, true); at += size }
    return bytes
  }
  for (const [name, content] of Object.entries(files)) {
    const path = new TextEncoder().encode(name), data = new TextEncoder().encode(content)
    // 버전, 이름은 UTF-8, 압축 없음, 시각 0, 날짜 1980-01-01
    const common: [2 | 4, number][] = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc32(data)], [4, data.length], [4, data.length], [2, path.length], [2, 0]]
    parts.push(record([[4, 0x04034b50], ...common]), path, data)
    index.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), path)
    offset += 30 + path.length + data.length
  }
  const count = Object.keys(files).length, size = index.reduce((sum, bytes) => sum + bytes.length, 0)
  return new Blob([...parts, ...index, record([[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, 0]])])
}
