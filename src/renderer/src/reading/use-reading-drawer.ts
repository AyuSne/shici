import { useCallback, useEffect, useRef, useState } from 'react'
import type { CreateThreadRequest, ThreadContextItem } from '../../../shared/threads'
import { showToast } from '../components/toast-store'
import { getChatStore, openChatThread, openThreadForMain } from '../chat/store'

/**
 * 三项面板共用一处抽屉的开关与轻问线程所有权。
 *
 * - 题目 / 原卷对照都不碰对话：只有真的切到「轻问」才就地打开这条主对象的对话，
 *   找不到就新开一条；再次切回来只激活同一条，不重发任何模型请求。
 * - 从词条卡或摘录进来时带自己的主对象与上下文，之后在面板间来回切仍认这一条。
 * - 换文章、换卷或换单元就整份作废：在途打开的结果既不改面板，也不打开抽屉。
 * - 抽屉关闭只收起呈现，不停止一条已经在生成的回答；再次打开仍在同一条对话里。
 */
export type ReadingDrawerTab = 'questions' | 'ask' | 'source'

/** 打开轻问时可覆盖的这一次请求：主对象、上下文预填与一次性摘录。 */
export type AskRequest = {
  main?: CreateThreadRequest['main']
  ensureSentenceContext?: boolean
  contextItem?: ThreadContextItem
  /** 这次要交给模型的全部材料；给出时整份替换，不再沿用线程原来的上下文。 */
  contextItems?: readonly ThreadContextItem[]
}

export type ReadingDrawerController = {
  /** 当前面板；null 表示抽屉关着。 */
  panel: ReadingDrawerTab | null
  /** 退出动画期间仍要呈现的上一块面板；动画结束由 `clearRendered` 清掉。 */
  renderedPanel: ReadingDrawerTab | null
  /** 正在为当前主对象打开轻问对话。 */
  openingAsk: boolean
  /** 当前主对象对应的那条轻问对话；还没打开过时为 null。 */
  askThreadId: string | null
  /** 抽屉已经开着时换面板；关着时打开到该面板。 */
  select: (panel: ReadingDrawerTab) => void
  /** 打开 / 切到轻问；可以带这一次自己的主对象与上下文。 */
  openAsk: (request?: AskRequest) => void
  /** 收回抽屉；不停止正在生成的回答。 */
  close: () => void
  /** 退出动画结束：不再呈现上一块面板。 */
  clearRendered: () => void
}

export function useReadingDrawer(options: {
  /** 阅读对象身份：换文章 / 换卷 / 换单元时整份重置。 */
  identity: string | null
  /** 轻问的默认主对象；没有可挂的对象时传 null。 */
  askMain: CreateThreadRequest['main'] | null
  onOpenChange: (open: boolean) => void
}): ReadingDrawerController {
  const { identity, askMain, onOpenChange } = options
  const [panel, setPanel] = useState<ReadingDrawerTab | null>(null)
  const [renderedPanel, setRenderedPanel] = useState<ReadingDrawerTab | null>(null)
  const [askThreadId, setAskThreadId] = useState<string | null>(null)
  const [openingAsk, setOpeningAsk] = useState(false)
  const [previousIdentity, setPreviousIdentity] = useState<string | null>(identity)

  const token = useRef(0)
  const abort = useRef<AbortController | null>(null)
  /** 这条阅读对象最近一次用过的轻问请求；切回「轻问」时还认它。 */
  const lastAskRequest = useRef<AskRequest | null>(null)

  // 换对象：这一帧就把面板与线程清掉，绝不让上一卷的面板或对话留在新卷上。
  if (previousIdentity !== identity) {
    setPreviousIdentity(identity)
    setPanel(null)
    setRenderedPanel(null)
    setAskThreadId(null)
    setOpeningAsk(false)
    lastAskRequest.current = null
  }

  // 换对象时作废在途打开：旧结果既不能激活对话，也不能落成新对象的面板。
  useEffect(() => {
    token.current += 1
    abort.current?.abort()
    abort.current = null
    setOpeningAsk(false)
  }, [identity])

  useEffect(() => {
    onOpenChange(panel !== null)
  }, [onOpenChange, panel])

  // 离开阅读页：收起抽屉的呈现，但不打断已经在生成的回答。
  useEffect(
    () => () => {
      token.current += 1
      abort.current?.abort()
      abort.current = null
      onOpenChange(false)
    },
    [onOpenChange]
  )

  const ensureAsk = useCallback(
    (request: AskRequest | null, revealOnSuccess: boolean) => {
      const explicit = request !== null
      const base = request ?? lastAskRequest.current
      const main = base?.main ?? askMain
      if (main === null) return
      const resolved: AskRequest = { ...(base ?? {}), main }
      lastAskRequest.current = resolved
      // 这次阅读里已经打开了这条对话：切回来只重新激活它，不再发一次打开请求，
      // 空白主对象也不会因此又建一条空对话。
      if (!explicit && askThreadId !== null) {
        openChatThread(askThreadId)
        setOpeningAsk(false)
        if (revealOnSuccess) {
          setPanel('ask')
          setRenderedPanel('ask')
        }
        return
      }
      const controller = new AbortController()
      abort.current?.abort()
      abort.current = controller
      const current = ++token.current
      setOpeningAsk(true)
      void openThreadForMain(main, {
        openInPlace: true,
        signal: controller.signal,
        ...(resolved.ensureSentenceContext === true ? { ensureSentenceContext: true } : {}),
        ...(resolved.contextItem === undefined ? {} : { contextItem: resolved.contextItem }),
        ...(resolved.contextItems === undefined ? {} : { contextItems: resolved.contextItems })
      }).then(
        (threadId) => {
          if (current !== token.current || controller.signal.aborted) return
          setOpeningAsk(false)
          if (threadId === null) {
            // 从顶栏 / 词条卡打开却没能开成：留在阅读页提示原因，不打开一扇空抽屉。
            if (!revealOnSuccess) return
            const message = getChatStore().error
            if (message !== null) showToast({ message, tone: 'error' })
            return
          }
          if (getChatStore().currentId !== threadId) return
          setAskThreadId(threadId)
          if (revealOnSuccess) {
            setPanel('ask')
            setRenderedPanel('ask')
          }
        },
        () => {
          if (current !== token.current) return
          setOpeningAsk(false)
        }
      )
    },
    [askMain, askThreadId]
  )

  const openAsk = useCallback(
    (request?: AskRequest) => {
      // 抽屉已经开着（比如正在看题目）就立刻切到轻问；从关闭状态点入口时，
      // 等这条对话真的打开了再呈现抽屉，失败就留在原处提示。
      const revealOnSuccess = panel === null
      if (!revealOnSuccess) {
        setPanel('ask')
        setRenderedPanel('ask')
      }
      ensureAsk(request ?? null, revealOnSuccess)
    },
    [ensureAsk, panel]
  )

  const select = useCallback(
    (next: ReadingDrawerTab) => {
      if (next === 'ask') {
        openAsk()
        return
      }
      setRenderedPanel(next)
      setPanel(next)
    },
    [openAsk]
  )

  const close = useCallback(() => {
    token.current += 1
    abort.current?.abort()
    abort.current = null
    setOpeningAsk(false)
    setPanel(null)
  }, [])

  const clearRendered = useCallback(() => setRenderedPanel(null), [])

  return {
    panel,
    renderedPanel,
    openingAsk,
    askThreadId,
    select,
    openAsk,
    close,
    clearRendered
  }
}
