/**
 * 测试用合成 PDF 生成器（纯 TypeScript，无外部依赖）：
 * 能生成带精确坐标的英文/中文文字层 PDF（通过 Type0 + ToUnicode CMap）、
 * 无文字层的纯图扫描件 PDF、以及损坏文件，供单测与 E2E 共享。
 */

export type SyntheticPdfTextItem = {
  text: string
  /** PDF 页面坐标（左上角原点，单位 pt，A4 宽 595 高 842）。 */
  x: number
  y: number
  fontSize?: number
}

export type SyntheticPdfPage = {
  width?: number
  height?: number
  items?: SyntheticPdfTextItem[]
  /** 为 true 时画一个简单矩形模拟扫描图片，不写入任何文字层。 */
  imageOnly?: boolean
}

const DEFAULT_WIDTH = 595
const DEFAULT_HEIGHT = 842

function toHex16(codeUnit: number): string {
  return codeUnit.toString(16).toUpperCase().padStart(4, '0')
}

/**
 * 为页面中出现的全部 Unicode 字符生成一份精确的 ToUnicode CMap，
 * 让 pdf.js 能原样抽出中英文文字与坐标，无需在测试仓库里塞入几 MB 字体文件。
 */
function buildToUnicodeCmap(chars: string[]): string {
  const lines: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange'
  ]
  const chunkSize = 100
  for (let i = 0; i < chars.length; i += chunkSize) {
    const chunk = chars.slice(i, i + chunkSize)
    lines.push(`${chunk.length} beginbfchar`)
    for (const ch of chunk) {
      const code = ch.charCodeAt(0)
      const hex = toHex16(code)
      lines.push(`<${hex}> <${hex}>`)
    }
    lines.push('endbfchar')
  }
  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end')
  return lines.join('\n')
}

function encodeUtf16Hex(text: string): string {
  let out = '<'
  for (let i = 0; i < text.length; i++) {
    out += toHex16(text.charCodeAt(i))
  }
  return `${out}>`
}

export function buildSyntheticPdf(pages: SyntheticPdfPage[]): Uint8Array {
  const uniqueChars = new Set<string>()
  for (const page of pages) {
    for (const item of page.items ?? []) {
      for (let i = 0; i < item.text.length; i++) {
        uniqueChars.add(item.text[i]!)
      }
    }
  }
  const hasText = uniqueChars.size > 0
  const objects: string[] = []
  const addObject = (body: string): number => {
    objects.push(body)
    return objects.length
  }

  // 1: Catalog, 2: Pages (placeholder, filled later)
  const catalogId = addObject('')
  const pagesId = addObject('')

  let fontId = 0
  if (hasText) {
    const cmapBody = buildToUnicodeCmap([...uniqueChars])
    const cmapId = addObject(
      `<< /Length ${Buffer.byteLength(cmapBody, 'utf8')} >>\nstream\n${cmapBody}\nendstream`
    )
    const descriptorId = addObject(
      `<< /Type /FontDescriptor /FontName /SimFont /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>`
    )
    const cidFontId = addObject(
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SimFont /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptorId} 0 R /DW 550 >>`
    )
    fontId = addObject(
      `<< /Type /Font /Subtype /Type0 /BaseFont /SimFont /Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${cmapId} 0 R >>`
    )
  }

  const pageIds: number[] = []
  for (const page of pages) {
    const width = page.width ?? DEFAULT_WIDTH
    const height = page.height ?? DEFAULT_HEIGHT
    const cmds: string[] = []

    if (page.imageOnly) {
      cmds.push('q 0.92 0.92 0.92 rg 40 40 515 762 re f Q')
    }
    for (const item of page.items ?? []) {
      const size = item.fontSize ?? 10.5
      // PDF 坐标系原点在左下角；把传入的左上角 y 转为 PDF y。
      const pdfY = Math.max(10, height - item.y - size)
      cmds.push(`BT /F1 ${size} Tf 1 0 0 1 ${item.x.toFixed(1)} ${pdfY.toFixed(1)} Tm ${encodeUtf16Hex(item.text)} Tj ET`)
    }

    const stream = cmds.join('\n')
    const contentId = addObject(
      `<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`
    )
    const resources = fontId > 0 ? `<< /Font << /F1 ${fontId} 0 R >> >>` : '<< >>'
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources ${resources} /Contents ${contentId} 0 R >>`
    )
    pageIds.push(pageId)
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  const chunks: string[] = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n']
  const offsets: number[] = [0]
  let byteOffset = Buffer.byteLength(chunks[0]!, 'binary')

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset)
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
    chunks.push(entry)
    byteOffset += Buffer.byteLength(entry, 'utf8')
  }

  const xrefOffset = byteOffset
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n']
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  }
  chunks.push(xrefLines.join(''))
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  )
  return Buffer.from(chunks.join(''), 'utf8')
}

/** 构造可分享的迷你四六级合成卷，用于自动回归与 E2E。 */
export function buildSampleCetPdf(options?: {
  examType?: 'cet4' | 'cet6'
  header?: string
  omitListening?: boolean
  doubleColumnOptions?: boolean
  crossPageHyphen?: boolean
  missingQuestion48?: boolean
  missingOption46D?: boolean
  incompleteWordBank?: boolean
  appendAnswerBooklet?: boolean
  injectInlineAnswerLeak?: boolean
  /** 同一身份、同一标题，但阅读正文与题目完全不同：用于验证「同名异卷」不被合并。 */
  alternateReading?: boolean
  /** 同一套卷的新版本：结构不变，正文有一处修正；用于验证换版重导与安全迁移。 */
  revisedReading?: boolean
}): Uint8Array {
  const examType = options?.examType ?? 'cet6'
  const header =
    options?.header ??
    (examType === 'cet4'
      ? '2027 年 6 月大学英语四级考试真题（第 1 套）'
      : '2027 年 6 月大学英语六级考试真题（第 1 套）')

  const page1: SyntheticPdfTextItem[] = [
    { x: 290, y: 24, text: '1' },
    { x: 180, y: 40, text: 'https://zhenti.burningvocabulary.cn' },
    { x: 160, y: 66, text: header },
    { x: 34, y: 92, text: 'Part I Writing (30 minutes)' },
    {
      x: 34,
      y: 112,
      text:
        examType === 'cet4'
          ? 'Directions: For this part, you are allowed 30 minutes to write an essay that begins'
          : 'Directions: For this part, you are allowed 30 minutes to write an essay that begins'
    },
    {
      x: 34,
      y: 126,
      text:
        examType === 'cet4'
          ? 'with the sentence "Campus robots are changing student life." Write 120 to 180 words.'
          : 'with the sentence "With growing globalization, students value cultural confidence."'
    },
    {
      x: 34,
      y: 140,
      text:
        examType === 'cet4'
          ? 'You should write your essay on Answer Sheet 1.'
          : 'Write at least 150 words but no more than 200 words on Answer Sheet 1.'
    },
    { x: 34, y: 165, text: 'Part II Listening Comprehension (30 minutes)' }
  ]

  if (options?.omitListening) {
    page1.push({
      x: 34,
      y: 188,
      text: '提示：2027 年 6 月六级全国只考两套听力，本套听力内容与第一二套相同，故本套未重复显示。'
    })
  } else {
    page1.push(
      { x: 34, y: 186, text: 'Section A' },
      {
        x: 34,
        y: 204,
        text:
          examType === 'cet4'
            ? 'Directions: In this section, you will hear three news reports.'
            : 'Directions: In this section, you will hear two long conversations.'
      },
      {
        x: 34,
        y: 216,
        text: 'Mark the corresponding letter on Answer Sheet 1.'
      },
      { x: 34, y: 228, text: 'Questions 1 to 2 are based on the conversation you have just heard.' }
    )
    if (options?.doubleColumnOptions) {
      page1.push(
        { x: 34, y: 248, text: '1. A. Alter perceptions of the wearer.' },
        { x: 310, y: 248, text: 'B. Win admiration from colleagues.' },
        { x: 34, y: 266, text: 'C. Enhance confidence at work.' },
        { x: 310, y: 266, text: 'D. Change daily appearance.' },
        { x: 34, y: 288, text: '2. A. Teach his son a lesson.' },
        { x: 310, y: 288, text: 'B. Change his password.' },
        { x: 34, y: 306, text: 'C. Ask neighbors for help.' },
        { x: 310, y: 306, text: 'D. Buy a larger desk.' }
      )
    } else {
      page1.push(
        { x: 34, y: 248, text: '1. A. Alter perceptions of the wearer.' },
        { x: 48, y: 266, text: 'B. Win admiration from colleagues.' },
        { x: 48, y: 284, text: 'C. Enhance confidence at work.' },
        { x: 48, y: 302, text: 'D. Change daily appearance.' },
        { x: 34, y: 324, text: '2. A. Teach his son a lesson.' },
        { x: 48, y: 342, text: 'B. Change his password.' },
        { x: 48, y: 360, text: 'C. Ask neighbors for help.' },
        { x: 48, y: 378, text: 'D. Buy a larger desk.' }
      )
    }
  }

  const page2: SyntheticPdfTextItem[] = [
    { x: 290, y: 24, text: '2' },
    { x: 34, y: 60, text: 'Part III Reading Comprehension (40 minutes)' },
    { x: 34, y: 80, text: 'Section A' },
    {
      x: 34,
      y: 98,
      text: 'Directions: In this section, there is a passage with ten blanks. Mark the corresponding letter on Answer Sheet 2.'
    },
    {
      x: 34,
      y: 120,
      text: 'The policy has failed everywhere it has been 26 in this county. Researchers sought to 27 how habits form.'
    },
    // 3-column word bank
    { x: 135, y: 152, text: 'A. anywhere' },
    { x: 257, y: 152, text: 'F. enacted' },
    { x: 371, y: 152, text: 'K. maintain' },
    { x: 135, y: 170, text: 'B. asserts' },
    { x: 257, y: 170, text: 'G. entails' },
    { x: 371, y: 170, text: 'L. notwithstanding' },
    { x: 135, y: 188, text: 'C. constituent' },
    { x: 257, y: 188, text: 'H. exemption' },
    { x: 371, y: 188, text: 'M. presume' },
    { x: 135, y: 206, text: 'D. correlated' },
    { x: 257, y: 206, text: 'I. impose' },
    { x: 371, y: 206, text: 'N. rehabilitation' },
    { x: 135, y: 224, text: 'E. determining' },
    { x: 257, y: 224, text: 'J. justify' }
  ]
  if (!options?.incompleteWordBank) {
    page2.push({ x: 371, y: 224, text: 'O. reproaching' })
  }

  page2.push(
    { x: 34, y: 260, text: 'Section B' },
    {
      x: 34,
      y: 278,
      text: 'Directions: In this section, you are going to read a passage with ten statements attached to it. Answer the questions on Answer Sheet 2.'
    },
    {
      x: 140,
      y: 300,
      text: options?.alternateReading ? 'Rethinking Urban Waste' : 'Meet the Digital Nomads'
    },
    {
      x: 34,
      y: 320,
      text: options?.alternateReading
        ? 'A. Cities now sort household waste at the source (从源头) to cut landfill volume.'
        : 'A. For those citizens of the world, remote work makes living nomadically (像游牧民那样) possible across cities.'
    },
    {
      x: 34,
      y: 342,
      text: options?.alternateReading
        ? 'B. Composting programs turn food scraps into fertilizer for public parks.'
        : options?.crossPageHyphen
          ? 'B. Many travellers search for reliable connectivity and collab-'
          : 'B. Many travellers search for reliable connectivity and collaboration in foreign cities.'
    }
  )

  const page3: SyntheticPdfTextItem[] = [{ x: 290, y: 24, text: '3' }]
  if (options?.crossPageHyphen && !options?.alternateReading) {
    page3.push({ x: 48, y: 60, text: 'oration in foreign cities despite time-zone hurdles.' })
  }
  page3.push(
    {
      x: 34,
      y: 86,
      text: options?.alternateReading
        ? '36. Urban recycling rates depend on convenient collection points.'
        : '36. Digital nomads value flexible living spaces around the world.'
    },
    {
      x: 34,
      y: 106,
      text: options?.alternateReading
        ? '37. Composting cuts the volume of waste sent to landfills.'
        : '37. Reliable connectivity remains essential for remote workers.'
    },
    { x: 34, y: 136, text: 'Section C' },
    {
      x: 34,
      y: 154,
      text: 'Directions: There are 2 passages in this section. Each passage is followed by some questions. Mark on Answer Sheet 2.'
    },
    { x: 34, y: 174, text: 'Passage One' },
    { x: 34, y: 192, text: 'Questions 46 to 50 are based on the following passage.' },
    {
      x: 34,
      y: 212,
      text: options?.alternateReading
        ? 'Coastal wetlands buffer storm surges and shelter juvenile fish along the shoreline.'
        : options?.revisedReading
          ? 'Recently workplace harassment has drawn renewed legal scrutiny across technology firms.'
        : 'Workplace harassment has drawn renewed legal scrutiny across technology firms in recent years.'
    },
    {
      x: 34,
      y: 236,
      text: options?.alternateReading
        ? '46. What function do coastal wetlands perform during storms?'
        : '46. Why have legal experts focused on workplace policies?'
    },
    {
      x: 48,
      y: 254,
      text: options?.alternateReading
        ? 'A. They absorb surge energy along the coast.'
        : 'A. Because harassment claims have risen sharply.'
    },
    {
      x: 48,
      y: 272,
      text: options?.alternateReading
        ? 'B. They block all fishing activity.'
        : 'B. Because remote offices eliminated all disputes.'
    },
    {
      x: 48,
      y: 290,
      text: options?.alternateReading
        ? 'C. They raise water temperatures.'
        : 'C. Because companies stopped publishing rules.'
    },
    ...(options?.missingOption46D
      ? []
      : [
          {
            x: 48,
            y: 308,
            text: options?.alternateReading
              ? 'D. They replace municipal drainage systems.'
              : 'D. Because courts refused to hear new cases.'
          }
        ]),
    {
      x: 34,
      y: 330,
      text: options?.alternateReading
        ? '47. Why are wetlands described as nurseries?'
        : '47. What is suggested about future compliance?'
    },
    {
      x: 48,
      y: 348,
      text: options?.alternateReading
        ? 'A. Young fish grow in their shallow waters.'
        : 'A. Clear reporting channels reduce risk.'
    },
    {
      x: 48,
      y: 366,
      text: options?.alternateReading
        ? 'B. They attract too many predators.'
        : 'B. Fewer managers will attend training.'
    },
    {
      x: 48,
      y: 384,
      text: options?.alternateReading
        ? 'C. They remain dry throughout the year.'
        : 'C. Staff will avoid written feedback.'
    },
    {
      x: 48,
      y: 402,
      text: options?.alternateReading
        ? 'D. They are rebuilt after every season.'
        : 'D. Rules will become purely optional.'
    }
  )

  if (options?.injectInlineAnswerLeak) {
    page3.push({ x: 48, y: 420, text: '【参考答案】47. A 解析：原文明确提到清晰的举报渠道可降低风险。' })
  }

  if (!options?.missingQuestion48) {
    page3.push(
      {
        x: 34,
        y: 444,
        text: options?.alternateReading
          ? '48. What threatens wetlands most according to the passage?'
          : '48. How do firms respond to complaints?'
      },
      {
        x: 48,
        y: 462,
        text: options?.alternateReading
          ? 'A. Unregulated coastal development.'
          : 'A. By reviewing internal procedures.'
      },
      {
        x: 48,
        y: 480,
        text: options?.alternateReading
          ? 'B. Federal conservation funding.'
          : 'B. By closing regional branches.'
      },
      {
        x: 48,
        y: 498,
        text: options?.alternateReading
          ? 'C. Seasonal fish migration.'
          : 'C. By suspending all hiring.'
      },
      {
        x: 48,
        y: 516,
        text: options?.alternateReading
          ? 'D. Public education campaigns.'
          : 'D. By removing employee surveys.'
      }
    )
  }

  page3.push(
    {
      x: 34,
      y: 540,
      text: options?.alternateReading
        ? '49. What does the author recommend for wetland protection?'
        : '49. What role do independent audits play?'
    },
    {
      x: 48,
      y: 558,
      text: options?.alternateReading
        ? 'A. Restoring natural buffers and limiting runoff.'
        : 'A. They verify whether reforms work.'
    },
    {
      x: 48,
      y: 576,
      text: options?.alternateReading
        ? 'B. Building more seawalls everywhere.'
        : 'B. They replace legal counsel.'
    },
    {
      x: 48,
      y: 594,
      text: options?.alternateReading
        ? 'C. Draining wetlands for agriculture.'
        : 'C. They delay annual reports.'
    },
    {
      x: 48,
      y: 612,
      text: options?.alternateReading
        ? 'D. Relying only on federal agencies.'
        : 'D. They lower product prices.'
    },
    { x: 34, y: 636, text: 'Passage Two' },
    { x: 34, y: 654, text: 'Questions 51 to 55 are based on the following passage.' },
    {
      x: 34,
      y: 674,
      text: options?.alternateReading
        ? 'Apprenticeship programs in advanced manufacturing help smaller towns retain skilled workers.'
        : 'Electrifying rural clinics with solar microgrids has improved reliability across regions.'
    },
    {
      x: 34,
      y: 696,
      text: options?.alternateReading
        ? '51. What advantage of apprenticeships is mentioned?'
        : '51. What benefit of solar microgrids is mentioned?'
    },
    {
      x: 48,
      y: 714,
      text: options?.alternateReading
        ? 'A. Local workers gain practical skills.'
        : 'A. More reliable electricity supply.'
    },
    {
      x: 48,
      y: 732,
      text: options?.alternateReading
        ? 'B. Towns must recruit from abroad.'
        : 'B. Higher diesel fuel consumption.'
    },
    {
      x: 48,
      y: 750,
      text: options?.alternateReading
        ? 'C. Employers reduce training budgets.'
        : 'C. Shorter clinic operating hours.'
    },
    {
      x: 48,
      y: 768,
      text: options?.alternateReading
        ? 'D. Factories relocate to large cities.'
        : 'D. Complete elimination of maintenance.'
    }
  )

  const page4: SyntheticPdfTextItem[] = [
    { x: 290, y: 24, text: '4' },
    { x: 34, y: 60, text: 'Part IV Translation (30 minutes)' },
    {
      x: 34,
      y: 80,
      text: 'Directions: For this part, you are allowed 30 minutes to translate a passage'
    },
    {
      x: 34,
      y: 94,
      text: 'from Chinese into English. You should write your answer on Answer Sheet 2.'
    },
    {
      x: 34,
      y: 112,
      text: '科技进步使中国的医疗事业得到快速发展。近年来，远程医疗使优质医疗资源惠及更多患者。'
    }
  ]

  const pages: SyntheticPdfPage[] = [
    { items: page1 },
    { items: page2 },
    { items: page3 },
    { items: page4 }
  ]

  if (options?.appendAnswerBooklet) {
    pages.push({
      items: [
        { x: 290, y: 24, text: '5' },
        { x: 210, y: 64, text: '参考答案与解析' },
        { x: 34, y: 92, text: 'Part I 参考范文' },
        {
          x: 34,
          y: 112,
          text: 'With growing globalization, students value cultural confidence. First and foremost, this model essay demonstrates a sample answer.'
        },
        { x: 34, y: 148, text: 'Part II & III 标准答案' },
        { x: 34, y: 168, text: '1-5 ABACD 26-30 FGKLM 46-50 AAABB' },
        { x: 34, y: 196, text: 'Part IV 参考译文' },
        {
          x: 34,
          y: 216,
          text: 'Technological progress has enabled rapid development in Chinese healthcare.'
        }
      ]
    })
  }

  return buildSyntheticPdf(pages)
}
