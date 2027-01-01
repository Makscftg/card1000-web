import { useState, useEffect, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import GameRulesForm from '../components/GameRulesForm'
import { normalizeRules, type GameRules } from '../types/gameRules'
import { getValidCards } from '../engine/trick'
import type { Card, GameState, PlayerState } from '../engine/types'
import type { LocalGameActions, RoundMark, ScoreHistoryEntry } from '../local/types'
import { isBotId } from '../local/botTurn'
import {
  REDEAL_AUTO_HIDE_MS,
  REDEAL_NOTIFICATION_OPTIONS,
  buildGameNotice,
  isNoticeLogEntry,
  readRedealNotificationMode,
  writeRedealNotificationMode,
  type RedealNotice,
  type RedealNotificationMode,
} from '../local/redealNotifications'
import { DESIGN_OPTIONS, isTableDesign, type TableDesign } from '../local/design'
import LastTrickView from '../components/LastTrickView'
import { getLatestTrick, type LastTrickViewData } from '../local/lastTrick'

interface GameTableProps {
  gameState: GameState
  meId: string
  actions: LocalGameActions
  onExit: () => void
  scoreHistory: ScoreHistoryEntry[]
  setScoreHistory: Dispatch<SetStateAction<ScoreHistoryEntry[]>>
  error?: string | null
  onDismissError: () => void
  initialLogCount?: number
  design?: TableDesign
  onDesignChange?: (design: TableDesign) => void
  onOpenRecovery?: () => void
}

// Совпадает с мобильным медиа-запросом в table.css (max-width: 1359px), (max-height: 779px).
// На компактной раскладке док действий переносится из скроллящегося стола
// в фиксированную нижнюю зону над рукой.
const COMPACT_LAYOUT_QUERY = '(max-width: 1359px), (max-height: 779px)'

const useCompactLayout = (): boolean => {
  const [compact, setCompact] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COMPACT_LAYOUT_QUERY).matches
      : false
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(COMPACT_LAYOUT_QUERY)
    const onChange = () => setCompact(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return compact
}

const MARRIAGE_POINTS = {
  hearts: { notrump: 100, trump: 100 },
  diamonds: { notrump: 80, trump: 80 },
  clubs: { notrump: 60, trump: 60 },
  spades: { notrump: 40, trump: 40 }
} as const

const PHASE_RU: Record<string, string> = {
  waiting: 'Ожидание',
  dealing: 'Раздача',
  bidding: 'Торги',
  talon_open: 'Прикуп',
  give_cards: 'Снос',
  declare_final_bid: 'Заказ',
  trick_playing: 'Розыгрыш',
  scoring: 'Подсчёт',
  round_finished: 'Финал'
}

const SUIT_ORDER = ['hearts', 'diamonds', 'clubs', 'spades']
const RANK_SORT: Record<string, number> = { '9': 0, 'J': 1, 'Q': 2, 'K': 3, '10': 4, 'A': 5 }

const sortHandForDisplay = (hand: Card[], order: 'asc' | 'desc'): Card[] =>
  [...hand].sort((a, b) => {
    const suitDiff = SUIT_ORDER.indexOf(a.suit) - SUIT_ORDER.indexOf(b.suit)
    if (suitDiff !== 0) return suitDiff
    const rankDiff = (RANK_SORT[a.rank] ?? 0) - (RANK_SORT[b.rank] ?? 0)
    return order === 'asc' ? rankDiff : -rankDiff
  })

const hasMarriage = (hand: Card[], suit: string): boolean => {
  const suitCards = hand.filter((c) => c.suit === suit)
  return suitCards.some((c: any) => c.rank === 'K') && suitCards.some((c: any) => c.rank === 'Q')
}

const sameCard = (a: Card | null | undefined, b: Card | null | undefined): boolean =>
  !!a && !!b && a.rank === b.rank && a.suit === b.suit

// Мини-бочка: контур + полоски, равные числу потраченных попыток (0..3).
const barrelGlyph = (attempts: number, dim: boolean, key: number) => (
  <svg key={key} className={`tt-rm-barrel ${dim ? 'is-dim' : ''}`} viewBox="0 0 10 12" aria-hidden="true">
    <path d="M2 1 Q0 6 2 11 L8 11 Q10 6 8 1 Z" fill="rgba(197,139,255,.12)" stroke="currentColor" strokeWidth={1.2} />
    {attempts >= 1 && <path d="M2.4 9.6 H7.6" stroke="currentColor" strokeWidth={1} />}
    {attempts >= 2 && <path d="M1.9 7.2 H8.1" stroke="currentColor" strokeWidth={1} />}
    {attempts >= 3 && <path d="M2.4 4.8 H7.6" stroke="currentColor" strokeWidth={1} />}
  </svg>
)

export default function GameTable({
  gameState,
  meId,
  actions,
  onExit,
  scoreHistory,
  setScoreHistory,
  error,
  onDismissError,
  initialLogCount = 0,
  design = 'modern',
  onDesignChange,
  onOpenRecovery,
}: GameTableProps) {
  const [drawer, setDrawer] = useState<'score' | 'rules' | 'trick' | null>(null)
  const compactLayout = useCompactLayout()

  // Ширина руки нужна, чтобы на компактной раскладке карты оставались
  // крупными: при нехватке места они перекрываются, а не сжимаются в мелкие.
  const handRef = useRef<HTMLDivElement | null>(null)
  const [handWidth, setHandWidth] = useState(0)
  useEffect(() => {
    const el = handRef.current
    if (!el) return
    const measure = () => setHandWidth(el.clientWidth)
    measure()
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure)
      ro.observe(el)
    }
    window.addEventListener('resize', measure)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [compactLayout])

  // На низких экранах (390×664) стол не помещается целиком: при смене фазы
  // или взятки подкручиваем скролл так, чтобы центральная зона (или ряд карт,
  // если зона выше окна стола) была видна. Повторяем после стабилизации
  // раскладки, чтобы не привязываться к промежуточным размерам.
  const stageRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!compactLayout) return
    let raf1 = 0
    let raf2 = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const align = () => {
      const st = stageRef.current
      if (!st) return
      const center = st.querySelector('.tt-zones') as HTMLElement | null
      if (!center) return
      const sr = st.getBoundingClientRect()
      const cr = center.getBoundingClientRect()
      if (!(cr.top < sr.top - 1 || cr.bottom > sr.bottom + 1)) return
      if (cr.height <= sr.height) {
        const offset = Math.max(0, (sr.height - cr.height) / 2)
        st.scrollTop = Math.max(0, st.scrollTop + (cr.top - sr.top) - offset)
        return
      }
      // Зона выше окна стола (390×664): показываем ряд карт целиком, а не
      // середину зоны. Если карт ещё нет — выравниваем зону по верху.
      // Прикуп: показываем заголовок «Прикуп · 3 карты» и верхний ряд рубашек,
      // третий ряд доступен прокруткой стола.
      if (center.querySelector('.tt-talon-head')) {
        st.scrollTop = Math.max(0, st.scrollTop + (cr.top - sr.top))
        return
      }
      // В торгах приоритет — активному слоту (например, «вы делаете ставку»):
      // показываем его целиком, если влезает, иначе — его зону ставки.
      const activeSlot = center.querySelector('.tt-slot.is-active') as HTMLElement | null
      let activeTarget: HTMLElement | null = null
      if (activeSlot) {
        activeTarget = activeSlot.getBoundingClientRect().height <= sr.height
          ? activeSlot
          : activeSlot.querySelector('.tt-slot-card, .tt-give-zone, .tt-bid-zone') as HTMLElement | null
      }
      const cardEls = activeTarget && activeTarget.getBoundingClientRect().width > 0
        ? [activeTarget]
        : [...center.querySelectorAll('.tt-slot-card, .tt-give-zone, .tt-bid-zone')]
          .filter(el => el.getBoundingClientRect().width > 0) as HTMLElement[]
      if (cardEls.length > 0) {
        const top = Math.min(...cardEls.map(el => el.getBoundingClientRect().top))
        const firstRow = cardEls.filter(el => Math.abs(el.getBoundingClientRect().top - top) < 2)
        const rowBottom = Math.max(...firstRow.map(el => el.getBoundingClientRect().bottom))
        const margin = Math.max(0, Math.min(26, (sr.height - (rowBottom - top)) / 2))
        st.scrollTop = Math.max(0, st.scrollTop + (top - sr.top) - margin)
      } else {
        st.scrollTop = Math.max(0, st.scrollTop + (cr.top - sr.top))
      }
    }
    let ro: ResizeObserver | null = null
    const stageEl = stageRef.current
    const centerEl = stageEl ? stageEl.querySelector('.tt-zones') : null
    if (centerEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => align())
      ro.observe(centerEl)
    }
    align()
    raf1 = requestAnimationFrame(() => {
      align()
      raf2 = requestAnimationFrame(align)
    })
    timer = setTimeout(align, 80)
    return () => {
      ro?.disconnect()
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      if (timer) clearTimeout(timer)
    }
  }, [
    compactLayout,
    gameState.phase,
    gameState.roundNumber,
    gameState.tricks.length,
    gameState.currentTrick.length,
    gameState.currentPlayerIndex,
    gameState.players.length,
  ])

  const [redealNotifyMode, setRedealNotifyMode] = useState<RedealNotificationMode>(() =>
    readRedealNotificationMode(meId)
  )
  const [redealNotices, setRedealNotices] = useState<RedealNotice[]>([])
  const seenLogsRef = useRef(initialLogCount)
  const redealTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const redealNoticeSeqRef = useRef(0)

  const changeRedealNotifyMode = (mode: RedealNotificationMode) => {
    setRedealNotifyMode(mode)
    writeRedealNotificationMode(meId, mode)
  }

  const dismissRedealNotice = (id: string) => {
    const timer = redealTimersRef.current.get(id)
    if (timer) {
      clearTimeout(timer)
      redealTimersRef.current.delete(id)
    }
    setRedealNotices(prev => prev.filter(notice => notice.id !== id))
  }

  // Следим за новыми записями журнала о пересдачах и показываем уведомления
  // только игроку-человеку (ботам они не нужны).
  useEffect(() => {
    const logs = gameState.logs || []
    if (seenLogsRef.current > logs.length) seenLogsRef.current = 0
    if (seenLogsRef.current === logs.length) return

    const startIndex = seenLogsRef.current
    const fresh = logs.slice(startIndex)
    seenLogsRef.current = logs.length

    if (isBotId(meId) || redealNotifyMode === 'off') return

    const created: RedealNotice[] = []
    fresh.forEach((entry, index) => {
      if (!isNoticeLogEntry(entry)) return
      redealNoticeSeqRef.current += 1
      const notice = buildGameNotice(
        entry,
        gameState.players,
        `${startIndex + index}-${entry.timestamp}-${redealNoticeSeqRef.current}`,
        gameState.rules
      )
      if (notice) created.push(notice)
    })
    if (created.length > 0) {
      setRedealNotices(prev => [...prev, ...created].slice(-3))
    }
  }, [
    gameState.logs.length,
    gameState.updatedAt,
    gameState.players,
    gameState.rules?.writeOffLimit,
    meId,
    redealNotifyMode,
  ])

  // Режим «не показывать» сразу убирает уже открытые уведомления.
  useEffect(() => {
    if (redealNotifyMode === 'off') setRedealNotices([])
  }, [redealNotifyMode])

  // Автоскрытие через 2 секунды; в ручном режиме уведомление живёт до «Закрыть».
  useEffect(() => {
    const timers = redealTimersRef.current
    const activeIds = new Set(redealNotices.map(notice => notice.id))
    for (const [id, timer] of timers) {
      if (!activeIds.has(id)) {
        clearTimeout(timer)
        timers.delete(id)
      }
    }

    if (redealNotifyMode !== 'auto') {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      return
    }

    for (const notice of redealNotices) {
      if (timers.has(notice.id)) continue
      const timer = setTimeout(() => {
        timers.delete(notice.id)
        setRedealNotices(prev => prev.filter(item => item.id !== notice.id))
      }, REDEAL_AUTO_HIDE_MS)
      timers.set(notice.id, timer)
    }
  }, [redealNotices, redealNotifyMode])

  useEffect(() => () => {
    for (const timer of redealTimersRef.current.values()) clearTimeout(timer)
    redealTimersRef.current.clear()
  }, [])

  const [giveAssignments, setGiveAssignments] = useState<Record<string, Card>>({})
  const [pendingGiveCard, setPendingGiveCard] = useState<Card | null>(null)

  const [marriageMode, setMarriageMode] = useState<'auto' | 'manual'>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('marriageMode') : null
    return saved === 'manual' ? 'manual' : 'auto'
  })
  const [queuedMarriage, setQueuedMarriage] = useState<string | null>(null)
  const [handOrder, setHandOrder] = useState<'asc' | 'desc'>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('handOrder') : null
    return saved === 'desc' ? 'desc' : 'asc'
  })
  const declaredMarriagesRef = useRef<string[]>([])

  const [finalBidAmount, setFinalBidAmount] = useState<number>(0)

  const [showTrickEndDelay, setShowTrickEndDelay] = useState<boolean>(false)
  const [lastTrickSnapshot, setLastTrickSnapshot] = useState<LastTrickViewData | null>(null)
  const trickEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Последняя взятка определяется по состоянию каждый рендер, а ключ
  // (раунд + номер взятки + признак прошлого раунда) меняется только при
  // появлении новой завершённой взятки — в том числе восьмой, после которой
  // движок сразу начинает следующий раунд.
  const latestTrickView = getLatestTrick(gameState)
  const latestTrickKey = latestTrickView
    ? `${latestTrickView.roundNumber}-${latestTrickView.trickNumber}-${latestTrickView.isPreviousRound ? 'prev' : 'cur'}`
    : null
  const shownTrickKeyRef = useRef<string | null>(latestTrickKey)

  const calculateMaxPossibleBid = (hand: Card[], trumpSuit: string | null): number => {
    let marriagePoints = 0
    const suits: ('hearts' | 'diamonds' | 'clubs' | 'spades')[] =
      ['hearts', 'diamonds', 'clubs', 'spades']
    for (const suit of suits) {
      if (hasMarriage(hand, suit)) {
        marriagePoints += MARRIAGE_POINTS[suit][suit === trumpSuit ? 'trump' : 'notrump']
      }
    }
    // Тузовый марьяж тоже даёт право торговаться выше: 4 туза = +200.
    const aceMarriageOn = gameState.rules?.aceMarriage && gameState.rules.aceMarriage !== 'off'
    if (aceMarriageOn && hand.filter((c) => c.rank === 'A').length === 4) {
      marriagePoints += 200
    }
    return 120 + marriagePoints
  }

  const generateValidBids = (currentBid: number, maxBid: number): number[] => {
    const bids: number[] = []
    const minBid = Math.max(100, currentBid)
    for (let bid = minBid; bid <= maxBid; bid += 5) bids.push(bid)
    return bids
  }

  const getValidBidAmounts = (): number[] => {
    const currentBid = gameState.bid || 0
    const minBid = Math.max(100, currentBid + 5)
    const maxBid = currentPlayer ? calculateMaxPossibleBid(currentPlayer.hand, gameState.trumpSuit) : 200
    return generateValidBids(minBid, Math.min(maxBid, 620))
  }

  // Черновик заказа синхронизируется с приходом нового состояния.
  useEffect(() => {
    setFinalBidAmount(gameState.bid > 0 ? gameState.bid : 100)
  }, [gameState.bid])

  // История раундов: в финале добавляем запись за последний сыгранный раунд.
  useEffect(() => {
    const round = gameState.roundNumber
    if (round <= 0) return
    const key = gameState.status === 'finished' ? round + 1 : round
    const currentScores: Record<string, number> = {}
    const currentMarks: Record<string, RoundMark> = {}
    gameState.players.forEach(p => {
      currentScores[p.id] = p.score
      // Счётчик бочек = уже случившиеся скатывания + текущий заход.
      // При падении на ноль движок обнуляет barrelSlides — иконки исчезают.
      currentMarks[p.id] = {
        barrels: (p.barrelSlides ?? 0) + (p.isOnBarrel ? 1 : 0),
        barrelAttempts: p.barrelAttempts ?? 0,
        onBarrel: !!p.isOnBarrel,
        bolts: p.bolts ?? 0,
        writeOffs: p.writeOffs ?? 0
      }
    })

    setScoreHistory(prev => {
      if (prev.some(entry => entry.roundNumber === key)) return prev
      return [{
        roundNumber: key,
        scores: currentScores,
        marks: currentMarks,
        writeOffLimit: gameState.rules?.writeOffLimit ?? 0
      }, ...prev].slice(0, 12)
    })
  }, [gameState?.roundNumber, gameState?.players, gameState?.status, setScoreHistory])

  const handlePlaceBid = (amount: number) => actions.placeBid(amount)

  const handlePassBid = () => actions.passBid()

  const handleTakeTalon = () => actions.takeTalon()

  const handleGiveCards = () => {
    const cardL = leftOpponent ? giveAssignments[leftOpponent.id] : undefined
    const cardR = rightOpponent ? giveAssignments[rightOpponent.id] : undefined
    if (!leftOpponent || !rightOpponent || !cardL || !cardR) return
    actions.giveCards([cardL, cardR], [leftOpponent.id, rightOpponent.id])
  }

  const handleDeclareFinalBid = () => {
    if (finalBidAmount >= (gameState.bid || 0)) {
      actions.declareFinalBid(finalBidAmount)
    }
  }

  const handleWriteOff = () => actions.writeOff()

  const handleRequestRedeal = () => actions.requestTalonRedeal()

  const handlePlayCard = (card: Card) => {
    if (!isCurrentPlayer || gameState.phase !== 'trick_playing') return

    const me = gameState.players.find(p => p.id === meId)
    const leading = gameState.currentTrick.length === 0
    const isMarriageCard = leading && (card.rank === 'K' || card.rank === 'Q')
    const hasMarriageInHand = !!me && hasMarriage(me.hand, card.suit)
    const marriageAllowed = gameState.rules?.marriageFromFirstTrick || (me?.tricksWon ?? 0) > 0
    const alreadyDeclared = declaredMarriagesRef.current.includes(card.suit)
    const shouldDeclare = isMarriageCard && hasMarriageInHand && marriageAllowed && !alreadyDeclared &&
      (marriageMode === 'auto' || queuedMarriage === card.suit)

    if (shouldDeclare) {
      // Козырем масть становится только в момент хода картой марьяжа (K или Q).
      declaredMarriagesRef.current.push(card.suit)
      actions.declareMarriage(card.suit)
    }

    setQueuedMarriage(null)
    actions.playCard(card)
  }

  const handleDeclareMarriage = (suit: string) => {
    if (!isCurrentPlayer || gameState.phase !== 'trick_playing') return
    if (!getAvailableMarriages().includes(suit)) return
    setQueuedMarriage(prev => prev === suit ? null : suit)
  }

  const getAvailableMarriages = () => {
    if (!currentPlayer) return []
    if (!isCurrentPlayer) return []
    if (gameState.phase !== 'trick_playing') return []
    if (gameState.currentTrick.length > 0) return []
    if (!gameState.rules?.marriageFromFirstTrick && (currentPlayer.tricksWon ?? 0) === 0) return []
    const suits = ['hearts', 'diamonds', 'clubs', 'spades']
    return suits.filter(suit => {
      const cards = currentPlayer.hand.filter((c) => c.suit === suit)
      return cards.some((c) => c.rank === 'K') &&
        cards.some((c) => c.rank === 'Q') &&
        !declaredMarriagesRef.current.includes(suit)
    })
  }

  useEffect(() => {
    if (!latestTrickView) {
      shownTrickKeyRef.current = null
      return
    }
    if (shownTrickKeyRef.current === latestTrickKey) return
    shownTrickKeyRef.current = latestTrickKey
    setLastTrickSnapshot({
      ...latestTrickView,
      trick: {
        ...latestTrickView.trick,
        cards: [...latestTrickView.trick.cards],
      },
    })
    setShowTrickEndDelay(true)
    if (trickEndTimerRef.current) clearTimeout(trickEndTimerRef.current)
    trickEndTimerRef.current = setTimeout(() => {
      setShowTrickEndDelay(false)
      setLastTrickSnapshot(null)
      trickEndTimerRef.current = null
    }, 2000)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestTrickKey])

  const dismissLastTrick = () => {
    if (trickEndTimerRef.current) {
      clearTimeout(trickEndTimerRef.current)
      trickEndTimerRef.current = null
    }
    setShowTrickEndDelay(false)
    setLastTrickSnapshot(null)
  }

  useEffect(() => () => {
    if (trickEndTimerRef.current) clearTimeout(trickEndTimerRef.current)
  }, [])

  useEffect(() => {
    if (gameState.phase !== 'give_cards') {
      setGiveAssignments({})
      setPendingGiveCard(null)
    }
  }, [gameState.phase, gameState.roundNumber])

  useEffect(() => {
    declaredMarriagesRef.current = []
    setQueuedMarriage(null)
  }, [gameState?.roundNumber])

  useEffect(() => {
    if (gameState.phase !== 'trick_playing') setQueuedMarriage(null)
  }, [gameState.phase])

  const switchMarriageMode = (mode: 'auto' | 'manual') => {
    setMarriageMode(mode)
    setQueuedMarriage(null)
    try { localStorage.setItem('marriageMode', mode) } catch { /* noop */ }
  }

  const pickGiveCard = (card: Card) => {
    const owner = Object.keys(giveAssignments).find(pid => sameCard(giveAssignments[pid], card))
    if (owner) {
      setGiveAssignments(prev => {
        const next = { ...prev }
        delete next[owner]
        return next
      })
      setPendingGiveCard(null)
      return
    }
    setPendingGiveCard((prev) => (sameCard(prev, card) ? null : card))
  }

  const assignGiveCard = (playerId: string) => {
    if (!pendingGiveCard) return
    setGiveAssignments(prev => {
      const next: Record<string, Card> = {}
      for (const pid of Object.keys(prev)) {
        if (!sameCard(prev[pid], pendingGiveCard)) next[pid] = prev[pid]
      }
      next[playerId] = pendingGiveCard
      return next
    })
    setPendingGiveCard(null)
  }

  const currentPlayer = gameState.players.find(p => p.id === meId)
  const visibleHand = sortHandForDisplay(
    (currentPlayer?.hand || []).filter((card) =>
      !Object.values(giveAssignments).some((assigned) => sameCard(assigned, card))
    ),
    handOrder
  )
  const toggleHandOrder = () => {
    const next = handOrder === 'asc' ? 'desc' : 'asc'
    setHandOrder(next)
    try { localStorage.setItem('handOrder', next) } catch { /* noop */ }
  }
  const isCurrentPlayer = gameState.players[gameState.currentPlayerIndex]?.id === meId

  const mySeatIndex = gameState.players.findIndex(p => p.id === meId)
  const seatAt = (offset: number) => {
    if (mySeatIndex === -1) return null
    return gameState.players[(mySeatIndex + offset) % gameState.players.length]
  }
  const leftOpponent = seatAt(1) || gameState.players.filter(p => p.id !== meId)[0]
  const rightOpponent = seatAt(2) || gameState.players.filter(p => p.id !== meId)[1]
  const thirdOpponent = gameState.players.length > 3 ? seatAt(3) : null

  const maxPossibleBid = currentPlayer
    ? calculateMaxPossibleBid(currentPlayer.hand, gameState.trumpSuit)
    : 200
  const validBids = generateValidBids(gameState.bid, Math.min(maxPossibleBid, 620))
  const currentTurn = gameState.players[gameState.currentPlayerIndex]
  const trumpDeclarer = gameState.trumpDeclarerId
    ? gameState.players.find(p => p.id === gameState.trumpDeclarerId)
    : undefined

  const writeOffLimit = gameState.rules?.writeOffLimit ?? 0
  const writeOffsUsed = currentPlayer?.writeOffs ?? 0
  const writeOffIncrement = gameState.goldenKon ? 2 : 1
  const writeOffLimitReached = writeOffLimit > 0 && writeOffsUsed + writeOffIncrement > writeOffLimit
  const goldenKonWriteOffUsed = gameState.goldenKon && (currentPlayer?.goldenKonWriteOffs ?? 0) >= 1
  const canWriteOff = gameState.rules?.writeOffEnabled !== false &&
    gameState.bidderId === meId && !writeOffLimitReached && !goldenKonWriteOffUsed

  // Правила меняются только на экране настроек — за столом они только для чтения.
  const canEditRules = false
  const rulesForm = normalizeRules(gameState.rules as Partial<GameRules>)
  const handleRulesChange = (_next: GameRules) => {
    // Изменение правил за столом не поддерживается.
  }

  const suitSym = (s: string) => s === 'hearts' ? '♥' : s === 'diamonds' ? '♦' : s === 'clubs' ? '♣' : '♠'
  const shortName = (name: string) => name.length > 8 ? name.slice(0, 8) + '…' : name
  const avatarClass = (player: PlayerState) => {
    if (player.id === meId) return 'tt-avatar-me'
    return gameState.players.indexOf(player) % 2 === 0 ? 'tt-avatar-a' : 'tt-avatar-b'
  }
  const initials = (player: PlayerState) => {
    if (player.id === meId) return 'ВЫ'
    return player.nickname.slice(0, 2).toUpperCase()
  }

  const phaseAction = (p: any) => {
    if (!p || gameState.players[gameState.currentPlayerIndex]?.id !== p.id) return ''
    const self = p.id === meId
    switch (gameState.phase) {
      case 'waiting': return self ? 'ждёте старта' : 'ждёт старта'
      case 'bidding': return self ? 'торгуетесь' : 'торгуется'
      case 'talon_open': return self ? 'берёте прикуп' : 'берёт прикуп'
      case 'give_cards': return self ? 'сносите карты' : 'снос карт'
      case 'declare_final_bid': return 'финальная ставка'
      case 'trick_playing': return self ? 'ваш ход' : 'ходит'
      default: return ''
    }
  }

  const showLastTrick = showTrickEndDelay && !!lastTrickSnapshot && gameState.currentTrick.length === 0
  const shownTrick = showLastTrick && lastTrickSnapshot
    ? lastTrickSnapshot.trick.cards
    : gameState.currentTrick
  const lastTrickWinnerId = showLastTrick && lastTrickSnapshot
    ? lastTrickSnapshot.trick.winnerId
    : null
  const shownTrickNumber = showLastTrick && lastTrickSnapshot
    ? lastTrickSnapshot.trickNumber
    : gameState.tricks.length + 1

  // Какие карты разрешены в текущей взятке: масть хода, при её отсутствии —
  // козырь. Движок проверяет это же правило, поэтому невалидные карты
  // блокируем в руке, чтобы не показывать ошибку «Invalid play».
  const legalTrickCards = gameState.phase === 'trick_playing' && isCurrentPlayer
    ? getValidCards(currentPlayer?.hand || [], gameState.currentTrick, gameState.trumpSuit)
    : []

  const trickPoints = gameState.currentTrick.reduce((sum: number, x: any) => sum + (x.card?.value || 0), 0)
  const barrelLimit = gameState.rules?.barrelAttempts ?? 3

  // ---------- визуальные блоки ----------

  const cardView = (card: any, extra = '') => (
    <div className={`tt-card suit-${card.suit} ${extra}`}>
      <span className="tt-corner"><b>{card.rank}</b><i>{suitSym(card.suit)}</i></span>
      <span className="tt-big-suit">{suitSym(card.suit)}</span>
      <span className="tt-corner tt-corner-b"><b>{card.rank}</b><i>{suitSym(card.suit)}</i></span>
    </div>
  )

  // Очки игрока за текущий раунд (до округлений и множителей, как их считает
  // scoreRound): взятки + все разыгранные марьяжи (обычные и тузовый).
  // Заявленный, но ещё не разыгранный марьяж не учитывается: его могут
  // не сыграть, и в конце раунда движок его сбросит без начисления.
  const getRoundPoints = (player: PlayerState): number => {
    let trickPoints = 0
    let marriagePoints = 0
    for (const trick of gameState.tricks) {
      if (trick.winnerId === player.id) trickPoints += trick.points || 0
      if (trick.marriageBonusOwnerId === player.id) {
        marriagePoints += trick.marriagePoints || 0
      }
    }
    const aceMarriage = player.aceMarriagePoints ?? 0
    return trickPoints + marriagePoints + aceMarriage
  }

  const seatPanel = (player: PlayerState | null | undefined, pos: 'left' | 'right' | 'self' | 'extra') => {
    if (!player) return null
    const idx = gameState.players.findIndex(p => p.id === player.id)
    const active = gameState.currentPlayerIndex === idx
    const action = phaseAction(player)
    const isBidder = gameState.bidderId === player.id
    const isTrumpDeclarer = gameState.trumpDeclarerId === player.id && !!gameState.trumpSuit
    const isBidding = gameState.phase === 'bidding'
    const bolts = player.bolts ?? 0
    const writeOffs = player.writeOffs ?? 0
    const writeOffLimitForSeat = gameState.rules?.writeOffLimit ?? 0
    const barrelAttempts = player.barrelAttempts ?? 0
    const barrelSlides = player.barrelSlides ?? 0
    const barrelActive = !!player.isOnBarrel || barrelSlides > 0
    const roundPoints = getRoundPoints(player)
    const statuses: { key: string; label: string; cls: string }[] = []
    if (action) statuses.push({ key: 'turn', label: action, cls: 'is-turn' })
    if (isTrumpDeclarer) statuses.push({ key: 'trump', label: `козырь ${suitSym(gameState.trumpSuit!)}`, cls: 'is-gold' })
    if (isBidder && gameState.bid > 0) {
      statuses.push({ key: 'bid', label: `${isBidding ? 'лидер' : 'заказчик'} ${gameState.bid}`, cls: 'is-gold' })
    }
    if (gameState.dealerIndex === idx) statuses.push({ key: 'dealer', label: 'раздающий', cls: '' })
    const woTitle = writeOffLimitForSeat > 0
      ? `Росписи: ${writeOffs} из ${writeOffLimitForSeat}`
      : `Росписи: ${writeOffs}`
    const barrelTitle = player.isOnBarrel
      ? `Бочка: попытка ${barrelAttempts} из ${barrelLimit}`
      : `Скатываний с бочки: ${barrelSlides}`
    return (
      <article className={`tt-seat tt-seat-${pos} ${active ? 'is-active' : ''}`} data-seat={player.id}>
        <div className="tt-seat-head">
          <div className={`tt-avatar ${avatarClass(player)}`}>{initials(player)}</div>
          <div className="tt-seat-body">
            <div className="tt-seat-top">
              <span className="tt-seat-name" title={player.nickname}>{player.nickname}</span>
              <span className={`tt-turn-dot ${active ? 'is-on' : ''}`} />
            </div>
            <div
              className="tt-seat-score"
              title={`Очки за раунд: ${roundPoints}. Всего в партии: ${player.score}`}
              aria-label={`Очки за раунд ${roundPoints}, всего в партии ${player.score}`}
            >
              <span className="tt-score-round">{roundPoints}</span>
              <span className="tt-score-sep"> / </span>
              <span className="tt-score-total">{player.score}</span>
            </div>
          </div>
        </div>
        <div className="tt-seat-statuses">
          {statuses.map(s => (
            <span key={s.key} className={`tt-seat-status ${s.cls}`}>{s.label}</span>
          ))}
        </div>
        <div className="tt-seat-marks">
          {bolts > 0 && (
            <span className="tt-mark tt-mark-bolts" title={`Болты: ${bolts}`} aria-label={`Болты: ${bolts}`}>
              <i className="tt-rm-bolt" aria-hidden="true">T</i>
              <b>{bolts}</b>
            </span>
          )}
          {writeOffs > 0 && (
            <span className="tt-mark tt-mark-writeoffs" title={woTitle} aria-label={woTitle}>
              <i className="tt-mark-wo-glyph" aria-hidden="true">Р</i>
              <b>{writeOffs}{writeOffLimitForSeat > 0 ? `/${writeOffLimitForSeat}` : ''}</b>
            </span>
          )}
          {barrelActive && (
            <span className="tt-mark tt-mark-barrel" title={barrelTitle} aria-label={barrelTitle}>
              {barrelGlyph(player.isOnBarrel ? barrelAttempts : 3, !player.isOnBarrel, 0)}
              <b>{player.isOnBarrel ? `${barrelAttempts}/${barrelLimit}` : `×${barrelSlides}`}</b>
            </span>
          )}
        </div>
      </article>
    )
  }

  const standingsView = () => {
    const ranked = [...gameState.players].sort((a, b) => b.score - a.score)
    const top = ranked[0]?.score ?? 0
    return (
      <div className="tt-standings">
        {ranked.map((player, place) => {
          const pct = Math.max(0, Math.min(100, (player.score / 1000) * 100))
          const cls = [
            'tt-standing',
            player.score === top ? 'is-leader' : '',
            player.score < 0 ? 'is-negative' : '',
            player.id === meId ? 'is-you' : ''
          ].filter(Boolean).join(' ')
          return (
            <div className={cls} key={player.id}>
              <span className="tt-stand-place" title="место">{place + 1}</span>
              <div className={`tt-stand-avatar ${avatarClass(player)}`}>{initials(player)}</div>
              <div className="tt-stand-body">
                <div className="tt-stand-top">
                  <span className="tt-stand-name">{player.nickname}</span>
                  <span className="tt-stand-score">{player.score}</span>
                </div>
                <div className="tt-stand-bar"><i style={{ width: `${pct}%` }} /></div>
              </div>
              <span className="tt-stand-tricks" title="взятки">{player.tricksWon}</span>
            </div>
          )
        })}
      </div>
    )
  }

  const roundMarkCell = (entry: ScoreHistoryEntry, player: PlayerState) => {
    const mark = entry.marks?.[player.id]
    const barrelCount = Math.min(mark?.barrels ?? 0, barrelLimit)
    const boltCount = Math.min(mark?.bolts ?? 0, 3)
    const writeOffs = mark?.writeOffs ?? 0
    const woLimit = entry.writeOffLimit ?? 0
    return (
      <span className="tt-rm-cell" style={{ ['--tt-bm' as any]: barrelLimit }}>
        <span
          className="tt-rm-barrels"
          title={barrelCount > 0 ? `бочек ${barrelCount}, попыток ${mark?.barrelAttempts ?? 0}/${barrelLimit}` : undefined}
        >
          {Array.from({ length: barrelCount }, (_, i) =>
            barrelGlyph(i === barrelCount - 1 ? (mark?.barrelAttempts ?? 0) : 3, !mark?.onBarrel, i)
          )}
        </span>
        <span className="tt-rm-score">{entry.scores[player.id] ?? 0}</span>
        <span className="tt-rm-after">
          <span className="tt-rm-bolts" title={boltCount > 0 ? `болты ${boltCount}` : undefined}>
            {Array.from({ length: boltCount }, (_, i) => (
              <i key={i} className={`tt-rm-bolt ${i % 2 === 0 ? 'is-r' : 'is-l'}`}>T</i>
            ))}
          </span>
          <span
            className="tt-rm-wo"
            title={writeOffs > 0 ? `росписи ${writeOffs}${woLimit > 0 ? `/${woLimit}` : ''}` : undefined}
          >
            {writeOffs > 0 && (
              <><b>Р</b><sup>{writeOffs}</sup>{woLimit > 0 && <span>/{woLimit}</span>}</>
            )}
          </span>
        </span>
      </span>
    )
  }

  const roundsView = () => (
    <div className="tt-rounds-scroll">
      {scoreHistory.length > 0 ? (
        <table className="tt-rounds-table tt-rm">
          <thead>
            <tr>
              <th>№</th>
              {gameState.players.map(p => (
                <th key={p.id}>{shortName(p.nickname)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {scoreHistory.map((entry, index) => {
              const shown = entry.roundNumber - 1
              const cls = index === 0 && gameState.status === 'finished'
                ? 'is-final'
                : index === 0 ? 'is-current' : ''
              return (
                <tr className={cls} key={index}>
                  <td className="tt-round-num">
                    {shown === 0
                      ? <span className="tt-round-start" title="Старт">—</span>
                      : shown}
                  </td>
                  {gameState.players.map(p => (
                    <td key={p.id}>{roundMarkCell(entry, p)}</td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <div className="tt-empty">Пока нет завершённых раундов</div>
      )}
    </div>
  )

  const trickZonesView = () => {
    const trickSlot = (player: PlayerState | null | undefined, pos: 'left' | 'right' | 'me') => {
      if (!player) return null
      const played = shownTrick.find((x: any) => x.playerId === player.id)
      const winning = !!lastTrickWinnerId && lastTrickWinnerId === player.id
      const label = played
        ? shownTrick.findIndex((x: any) => x.playerId === player.id) === 0 ? 'заход' : 'карта в взятке'
        : 'ждёт карту'
      return (
        <div className={`tt-slot tt-slot-${pos} ${winning ? 'is-winning' : ''} ${player.id === meId ? 'is-you' : ''}`}>
          <div className="tt-slot-who">
            <span className={`tt-slot-avatar ${avatarClass(player)}`}>{initials(player)}</span>
            <span>{player.nickname}</span>
          </div>
          <div className={`tt-slot-card ${played ? 'has-card' : ''}`}>
            {played ? cardView(played.card) : <span>{label}</span>}
          </div>
          <div className="tt-slot-tag">{winning ? 'забирает' : played ? label : ''}</div>
        </div>
      )
    }
    const shownPoints = shownTrick.reduce((sum: number, x: any) => sum + (x.card?.value || 0), 0)
    const trickWinner = gameState.players.find(p => p.id === lastTrickWinnerId)
    const leadLine = showLastTrick
      ? `Забирает ${trickWinner?.nickname || '—'}`
      : `Ход: ${isCurrentPlayer ? 'Вы' : currentTurn?.nickname || '—'}`
    const trickTitle = showLastTrick && lastTrickSnapshot
      ? `Взятка ${lastTrickSnapshot.trickNumber} из 8${lastTrickSnapshot.isPreviousRound ? ` · раунд ${lastTrickSnapshot.roundNumber}` : ''}`
      : `Взятка ${shownTrickNumber} из 8`
    return (
      <>
        {compactLayout && (
          <div className="tt-trick-head">
            <div className="tt-trick-head-top">
              <span className="tt-trick-title">{trickTitle}</span>
              <span className="tt-trick-points">{shownPoints} очков</span>
            </div>
            <div className="tt-trick-lead">{leadLine}</div>
          </div>
        )}
        {trickSlot(leftOpponent, 'left')}
        {trickSlot(rightOpponent, 'right')}
        {trickSlot(currentPlayer, 'me')}
        {thirdOpponent && <div className="tt-slot tt-slot-extra">
          <div className="tt-slot-who"><span className="tt-slot-avatar tt-avatar-b">{initials(thirdOpponent)}</span><span>{thirdOpponent.nickname}</span></div>
          <div className="tt-slot-card"><span>четвёртый игрок</span></div>
        </div>}
      </>
    )
  }

  const zonesView = () => {
    if (gameState.phase === 'bidding') {
      const bidSlot = (player: PlayerState | null | undefined, pos: 'left' | 'right' | 'me') => {
        if (!player) return null
        const idx = gameState.players.findIndex(p => p.id === player.id)
        const active = gameState.currentPlayerIndex === idx
        const said = (gameState.bidActions || []).find((a: any) => a.playerId === player.id)
        const state = said ? said.action : 'waiting'
        const debugPos = pos === 'me' ? 'bottom-0' : pos === 'right' ? 'right-0' : 'left-0'
        return (
          <div
            className={`tt-slot tt-slot-${pos} ${debugPos} ${active ? 'is-active' : ''}`}
            data-bid-zone={player.id}
            data-bid-state={state}
          >
            <div className="tt-slot-who" data-bid-name>
              <span className={`tt-slot-avatar ${avatarClass(player)}`}>{initials(player)}</span>
              <span>{player.nickname}</span>
            </div>
            <div className={`tt-bid-zone ${active ? 'is-active' : said ? (said.action === 'pass' ? 'is-pass' : 'is-bid') : ''}`} data-bid-value>
              {!said ? (
                <span className="tt-bid-wait">{active ? (player.id === meId ? 'вы делаете ставку' : 'делает ставку') : 'ждёт ставку'}</span>
              ) : said.action === 'pass' ? (
                <span className="tt-bid-said-pass">пас</span>
              ) : (
                <>
                  <span className="tt-bid-amount">{said.amount}</span>
                  <span className="tt-bid-sub">очков</span>
                </>
              )}
            </div>
          </div>
        )
      }
      return (
        <>
          {bidSlot(leftOpponent, 'left')}
          {bidSlot(rightOpponent, 'right')}
          {bidSlot(currentPlayer, 'me')}
        </>
      )
    }

    if (gameState.phase === 'give_cards') {
      const giveSlot = (player: PlayerState | null | undefined, pos: 'left' | 'right') => {
        if (!player) return null
        const assigned = giveAssignments[player.id]
        const canPlace = isCurrentPlayer && !!pendingGiveCard && !assigned
        return (
          <div className={`tt-slot tt-slot-${pos}`}>
            <div className="tt-slot-who">
              <span className={`tt-slot-avatar ${avatarClass(player)}`}>{initials(player)}</span>
              <span>{player.nickname}</span>
            </div>
            <button
              type="button"
              data-give-zone={player.id}
              data-give-filled={assigned ? '1' : '0'}
              disabled={!isCurrentPlayer || (!assigned && !pendingGiveCard)}
              className={`tt-give-zone ${assigned ? 'is-filled' : canPlace ? 'is-ready' : ''}`}
              onClick={() => {
                if (!isCurrentPlayer) return
                if (assigned) pickGiveCard(assigned)
                else if (pendingGiveCard) assignGiveCard(player.id)
              }}
            >
              {assigned ? cardView(assigned) : <span>{canPlace ? 'положить сюда' : 'пусто'}</span>}
            </button>
            <div className="tt-slot-tag">{assigned ? 'вернуть' : ''}</div>
          </div>
        )
      }
      return (
        <>
          {giveSlot(leftOpponent, 'left')}
          {giveSlot(rightOpponent, 'right')}
          <div className="tt-slot tt-slot-me">
            <div className="tt-slot-who"><span className="tt-slot-avatar tt-avatar-me">ВЫ</span><span>Вы</span></div>
            <div className="tt-slot-card">
              <span>{pendingGiveCard ? `${pendingGiveCard.rank}${suitSym(pendingGiveCard.suit)} выбрана` : 'выберите карту'}</span>
            </div>
            <div className="tt-slot-tag">зона сноса</div>
          </div>
        </>
      )
    }

    if (gameState.phase === 'trick_playing' || gameState.phase === 'round_finished') {
      return trickZonesView()
    }

    if (gameState.phase === 'talon_open') {
      const showTalon = gameState.rules?.showTalonToAll !== false
      const talonSlot = (pos: 'left' | 'right' | 'me', index: number) => {
        const card = gameState.talon[index - 1]
        const faceUp = showTalon && !!card
        return (
          <div
            key={pos}
            className={`tt-slot tt-slot-${pos} tt-slot-talon`}
            data-talon-slot={index}
            data-talon-face={faceUp ? 'up' : 'down'}
            title={faceUp
              ? `Прикуп: ${card.rank} ${suitSym(card.suit)}`
              : `Прикуп: ${gameState.talon.length} карты`}
          >
            {faceUp ? (
              <div className="tt-slot-card has-card">
                {cardView(card)}
              </div>
            ) : (
              <div className="tt-slot-card tt-slot-back">
                <div className="tt-card-back">1000</div>
              </div>
            )}
          </div>
        )
      }
      return (
        <>
          {compactLayout && (
            <div className="tt-trick-head tt-talon-head">
              <div className="tt-trick-head-top">
                <span className="tt-trick-title">Прикуп</span>
                <span className="tt-trick-points">{gameState.talon.length} карты</span>
              </div>
            </div>
          )}
          {talonSlot('left', 1)}
          {talonSlot('right', 2)}
          {talonSlot('me', 3)}
        </>
      )
    }

    if (gameState.phase === 'declare_final_bid') {
      return (
        <div className="tt-slot tt-slot-me">
          <div className="tt-slot-who"><span className="tt-slot-avatar tt-avatar-me">ВЫ</span><span>Заказ</span></div>
          <div className="tt-slot-card"><span className="tt-slot-value">заказ {gameState.bid}</span></div>
          <div className="tt-slot-tag">{gameState.players.find(p => p.id === gameState.bidderId)?.nickname || '—'}</div>
        </div>
      )
    }

    return (
      <div className="tt-slot tt-slot-me">
        <div className="tt-slot-card"><span>ожидание начала партии</span></div>
      </div>
    )
  }

  const dockView = () => {
    switch (gameState.phase) {
      case 'waiting':
        return (
          <div className="tt-panel">
            <div className="tt-dock-head"><span className="tt-dock-title">Стол</span><b>{gameState.players.length}/3</b></div>
            <div className="tt-dock-row">
              <span className="tt-hint">Раздача начинается автоматически</span>
            </div>
          </div>
        )

      case 'bidding': {
        const lowScore = (currentPlayer?.score ?? 0) <= -120
        const canOpenAt100 = gameState.bid === 0
        const hideBids = lowScore && !canOpenAt100
        return (
          <div className="tt-panel tt-panel-bidding">
            <div className="tt-dock-head tt-bid-head">
              <span className="tt-dock-title">Торги</span>
              <b>{gameState.bid}</b>
              <span className="tt-dock-who">
                {gameState.bid > 0
                  ? `лидер · ${gameState.players.find(p => p.id === gameState.bidderId)?.nickname || '—'}`
                  : 'ставок пока нет'}
              </span>
              {isCurrentPlayer && (
                <button className="tt-bid-btn tt-bid-pass" onClick={handlePassBid}>Пас</button>
              )}
            </div>
            {isCurrentPlayer ? (
              <>
                {hideBids ? (
                  <div className="tt-hint">Счёт −120 или ниже: торговаться нельзя</div>
                ) : (
                  <div className="tt-bid-grid">
                    {getValidBidAmounts()
                      .filter(bid => !(lowScore && bid !== 100))
                      .slice(0, 12)
                      .map(bid => (
                        <button key={bid} className="tt-bid-btn" onClick={() => handlePlaceBid(bid)}>{bid}</button>
                      ))}
                  </div>
                )}
                <div className="tt-dock-row tt-bid-foot">
                  <span className="tt-hint">Минимум {Math.max(100, gameState.bid + 5)} · шаг 5</span>
                </div>
              </>
            ) : (
              <div className="tt-hint">Ход: {currentTurn?.nickname || '—'}</div>
            )}
          </div>
        )
      }

      case 'talon_open':
        return (
          <div className="tt-panel">
            <div className="tt-dock-head"><span className="tt-dock-title">Прикуп</span><b>{gameState.talon.length}</b></div>
            <div className="tt-dock-row">
              {isCurrentPlayer ? (
                <button className="tt-action tt-action-gold" onClick={handleTakeTalon}>Взять прикуп</button>
              ) : (
                <span className="tt-hint">Ждём, пока заказчик возьмёт прикуп</span>
              )}
            </div>
          </div>
        )

      case 'give_cards': {
        const placed = [leftOpponent, rightOpponent].filter(p => p && giveAssignments[p.id]).length
        return (
          <div className="tt-panel">
            <div className="tt-dock-head"><span className="tt-dock-title">Снос</span><b>{placed}/2</b></div>
            {isCurrentPlayer && (
              <div className="tt-dock-row">
                <button
                  className="tt-action tt-action-green"
                  disabled={placed !== 2}
                  onClick={handleGiveCards}
                >
                  Передать ({placed}/2)
                </button>
                {canWriteOff && (
                  <button className="tt-action tt-action-rose" data-writeoff="1" onClick={handleWriteOff}>Расписаться</button>
                )}
                {gameState.bidderId === meId && (writeOffLimit > 0 || goldenKonWriteOffUsed) && (
                  <span className="tt-hint" data-writeoff-state={writeOffLimitReached || goldenKonWriteOffUsed ? 'limit' : 'ok'}>
                    {writeOffLimitReached
                      ? 'Лимит росписей исчерпан'
                      : goldenKonWriteOffUsed
                        ? 'На золотом кону роспись уже использована'
                        : `Росписи: ${writeOffsUsed}/${writeOffLimit}${gameState.goldenKon ? ' · на золотом кону роспись = 2' : ''}`}
                  </span>
                )}
                {gameState.rules?.redealTalonUnder5 === true &&
                  gameState.bidderId === meId &&
                  gameState.bid === 100 &&
                  (gameState.talonPoints ?? 99) < 5 && (
                    <button className="tt-action tt-action-sky" data-redeal="1" onClick={handleRequestRedeal}>
                      Пересдача (прикуп {gameState.talonPoints ?? 0})
                    </button>
                  )}
              </div>
            )}
            <div className="tt-hint" data-give-pending={pendingGiveCard ? '1' : '0'}>
              {pendingGiveCard
                ? `Выбрана ${pendingGiveCard.rank}${suitSym(pendingGiveCard.suit)} — кликните по игроку`
                : 'Кликните карту в руке, затем зону игрока'}
            </div>
          </div>
        )
      }

      case 'declare_final_bid':
        return (
          <div className="tt-panel">
            <div className="tt-dock-head"><span className="tt-dock-title">Финальная ставка</span><b>{gameState.bid}</b></div>
            {isCurrentPlayer && (
              <div className="tt-dock-row">
                <select
                  className="tt-select"
                  value={finalBidAmount}
                  onChange={e => setFinalBidAmount(Number(e.target.value))}
                >
                  {validBids.map(bid => <option key={bid} value={bid}>{bid}</option>)}
                </select>
                <button
                  className="tt-action tt-action-purple"
                  disabled={finalBidAmount < (gameState.bid || 0)}
                  onClick={handleDeclareFinalBid}
                >
                  Заказ {finalBidAmount}
                </button>
                {canWriteOff && (
                  <button className="tt-action tt-action-rose" data-writeoff="1" onClick={handleWriteOff}>Расписаться</button>
                )}
                {gameState.bidderId === meId && (writeOffLimit > 0 || goldenKonWriteOffUsed) && (
                  <span className="tt-hint" data-writeoff-state={writeOffLimitReached || goldenKonWriteOffUsed ? 'limit' : 'ok'}>
                    {writeOffLimitReached
                      ? 'Лимит росписей исчерпан'
                      : goldenKonWriteOffUsed
                        ? 'На золотом кону роспись уже использована'
                        : `Росписи: ${writeOffsUsed}/${writeOffLimit}${gameState.goldenKon ? ' · на золотом кону роспись = 2' : ''}`}
                  </span>
                )}
              </div>
            )}
          </div>
        )

      case 'trick_playing':
        return (
          <>
            <div className="tt-panel">
              <div className="tt-summary-top">
                <span>{showLastTrick ? 'Последняя взятка' : `Взятка ${shownTrickNumber} из 8`}</span>
                <span className="tt-summary-points">{trickPoints} очков</span>
              </div>
              <div className="tt-summary-lead">
                {showLastTrick
                  ? `Забирает ${gameState.players.find(p => p.id === lastTrickWinnerId)?.nickname || '—'}`
                  : `Ход: ${currentTurn?.nickname || '—'}`}
              </div>
              <div className="tt-summary-bar"><i style={{ width: `${Math.min(100, (gameState.tricks.length / 8) * 100)}%` }} /></div>
              <div className="tt-dock-row">
                <span className="tt-marriage">Марьяж</span>
                <button className={`tt-seg ${marriageMode === 'auto' ? 'is-on' : ''}`} onClick={() => switchMarriageMode('auto')}>авто</button>
                <button className={`tt-seg ${marriageMode === 'manual' ? 'is-on' : ''}`} onClick={() => switchMarriageMode('manual')}>вручную</button>
                {marriageMode === 'manual' && isCurrentPlayer && getAvailableMarriages().map(suit => (
                  <button
                    key={suit}
                    className={`tt-bid-btn ${queuedMarriage === suit ? 'is-on' : ''}`}
                    title="Объявить марьяж и сыграть K или Q этой масти"
                    onClick={() => handleDeclareMarriage(suit)}
                  >
                    {suitSym(suit)}
                  </button>
                ))}
                {marriageMode === 'manual' && queuedMarriage && (
                  <span className="tt-hint">сыграйте K или Q {suitSym(queuedMarriage)}</span>
                )}
                {showLastTrick && (
                  <button
                    className="tt-action tt-action-gold"
                    onClick={dismissLastTrick}
                  >
                    Далее
                  </button>
                )}
              </div>
            </div>
            <div className="tt-turn-banner">
              <span className="tt-pulse" />
              <span>{isCurrentPlayer ? 'Ваш ход · выберите карту' : `Ход ${currentTurn?.nickname || '—'}`}</span>
            </div>
          </>
        )

      default:
        return (
          <div className="tt-panel">
            <div className="tt-hint">
              {gameState.phase === 'round_finished' ? 'Партия завершена' : gameState.phase}
            </div>
          </div>
        )
    }
  }

  // Раскладка руки «полками по мастям»: размер карт не уменьшается
  // (82×116 на компактной, 92×130 на десктопе), масть никогда не разрывается
  // между рядами. Если все карты влезают в один ряд (с минимальным
  // перекрытием) — один ряд; иначе два ряда целыми мастями.
  const handItems = visibleHand.map((card, index) => ({ card: card as any, index }))
  const suitGroupsAll: { card: any; index: number }[][] = []
  handItems.forEach((item) => {
    const last = suitGroupsAll[suitGroupsAll.length - 1]
    if (last && last[0].card.suit === item.card.suit) last.push(item)
    else suitGroupsAll.push([item])
  })

  type HandRowLayout = { groups: { card: any; index: number }[][]; overlap: number }
  const HAND_CARD_W = 82
  const HAND_INTRA_GAP = 4
  const HAND_SUIT_GAP = 10
  const fitGroups = (
    groups: { card: any; index: number }[][],
    width: number
  ): { overlap: number } => {
    const n = groups.reduce((sum, g) => sum + g.length, 0)
    const g = groups.length
    if (n === 0 || g === 0) return { overlap: 0 }
    const intraCount = n - g
    const fullWidth = n * HAND_CARD_W + intraCount * HAND_INTRA_GAP + (g - 1) * HAND_SUIT_GAP
    if (fullWidth <= width + 0.01) return { overlap: 0 }
    if (intraCount === 0) return { overlap: 0 }
    const base = n * HAND_CARD_W + (g - 1) * HAND_SUIT_GAP
    return { overlap: Math.max(0, (base - width) / intraCount) }
  }
  const splitIntoTwoRows = (groups: { card: any; index: number }[][]) => {
    let bestSplit = -1
    let bestScore = Infinity
    let fallbackSplit = 1
    let fallbackScore = Infinity
    for (let split = 1; split < groups.length; split++) {
      const left = groups.slice(0, split)
      const right = groups.slice(split)
      const lo = fitGroups(left, handWidth).overlap
      const ro = fitGroups(right, handWidth).overlap
      const lc = left.reduce((sum, g) => sum + g.length, 0)
      const rc = right.reduce((sum, g) => sum + g.length, 0)
      const score = Math.max(lo, ro) * 1000 + Math.max(lc, rc) * 10 + Math.abs(lc - rc)
      if (score < fallbackScore) {
        fallbackScore = score
        fallbackSplit = split
      }
      // Не больше 6 карт в ряду — как и в жадном алгоритме.
      if (lc > 6 || rc > 6) continue
      if (score < bestScore) {
        bestScore = score
        bestSplit = split
      }
    }
    const split = bestSplit >= 0 ? bestSplit : fallbackSplit
    return [groups.slice(0, split), groups.slice(split)]
  }
  let handRowLayouts: HandRowLayout[] = []
  if (compactLayout && handWidth > 0 && handItems.length > 0) {
    const singleOverlap = fitGroups(suitGroupsAll, handWidth).overlap
    // Один ряд допускаем с минимальным перекрытием: до 12px на телефоне
    // (390–480) и до 19px на планшете (768).
    const singleLimit = handWidth >= 600 ? 19 : 12
    if (singleOverlap <= singleLimit + 0.01 || suitGroupsAll.length <= 1) {
      handRowLayouts = [{ groups: suitGroupsAll, overlap: singleOverlap }]
    } else {
      // Жадные ряды целыми мастями: не больше 6 карт в ряду.
      const MAX_ROW_CARDS = 6
      let rows: { card: any; index: number }[][][] = []
      let current: { card: any; index: number }[][] = []
      let currentCount = 0
      suitGroupsAll.forEach((group) => {
        if (currentCount > 0 && currentCount + group.length > MAX_ROW_CARDS) {
          rows.push(current)
          current = []
          currentCount = 0
        }
        current.push(group)
        currentCount += group.length
      })
      if (current.length > 0) rows.push(current)
      // Строго два ряда: если жадный алгоритм уложил всё в один ряд, но
      // перекрытие больше допустимого для одного ряда, или получилось бы
      // больше двух рядов — делим по границе мастей на два ряда.
      const needsTwoRowsSplit = rows.length === 1 || rows.length > 2
      if (needsTwoRowsSplit && suitGroupsAll.length > 1) {
        rows = splitIntoTwoRows(suitGroupsAll)
      }
      handRowLayouts = rows.map((groups) => ({ groups, overlap: fitGroups(groups, handWidth).overlap }))
      // Если ряд всё равно пришлось перекрыть сильнее допустимого (например,
      // 6 карт в ряду на 480), пробуем разделить иначе по границе мастей.
      const rowOverlapLimit = handWidth < 440 ? 26 : 12
      const worstOverlap = Math.max(...handRowLayouts.map((row) => row.overlap))
      if (handRowLayouts.length === 2 && worstOverlap > rowOverlapLimit + 0.01) {
        const alt = splitIntoTwoRows(suitGroupsAll).map((groups) => ({
          groups,
          overlap: fitGroups(groups, handWidth).overlap
        }))
        const altWorst = Math.max(...alt.map((row) => row.overlap))
        if (altWorst < worstOverlap - 0.5) handRowLayouts = alt
      }
    }
  } else {
    handRowLayouts = [{ groups: suitGroupsAll, overlap: 0 }]
  }
  const handHasOverlap = handRowLayouts.some((row) => row.overlap > 0.5)

  const finalWinner = gameState.status === 'finished'
    ? [...gameState.players].sort((a, b) => b.score - a.score)[0]
    : null

  return (
    <div className="tt-root">
      {error && (
        <div
          role="alert"
          className="fixed left-1/2 top-3 z-50 flex w-[min(92vw,560px)] -translate-x-1/2 items-center justify-between gap-3 rounded-xl border border-red-400/40 bg-[#2a0d12]/95 px-4 py-2 text-sm text-[#ffd8dc] shadow-lg"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onDismissError}
            className="shrink-0 rounded-lg border border-[#ffd8dc]/35 px-2.5 py-1 text-xs font-semibold transition hover:bg-[#ffd8dc]/10"
          >
            Закрыть
          </button>
        </div>
      )}
      {!isBotId(meId) && redealNotifyMode !== 'off' && redealNotices.length > 0 && (
        <div className="tt-redeal-toasts" role="status" aria-live="polite">
          {redealNotices.map(notice => (
            <div
              className="tt-redeal-toast"
              key={notice.id}
              data-redeal-notice={notice.id}
              data-notice-kind={notice.kind}
            >
              <div className="tt-redeal-head">
                <div className="tt-redeal-title">
                  {notice.kind === 'writeOff' ? 'Роспись' : 'Пересдача'}
                </div>
                <button
                  type="button"
                  className="tt-redeal-close"
                  onClick={() => dismissRedealNotice(notice.id)}
                  aria-label="Закрыть уведомление"
                  title="Закрыть"
                >
                  ×
                </button>
              </div>
              {notice.kind === 'writeOff' ? (
                <>
                  <div className="tt-redeal-line">
                    <b>Расписался:</b> {notice.requesterName}
                  </div>
                  {notice.bid !== undefined && (
                    <div className="tt-redeal-line">
                      <b>Заказ:</b> {notice.bid}
                    </div>
                  )}
                  {notice.share !== undefined && (
                    <div className="tt-redeal-line">
                      <b>Соперникам:</b> по {notice.share}
                    </div>
                  )}
                  {notice.penalty !== undefined && notice.penalty > 0 && (
                    <div className="tt-redeal-line">
                      <b>Штраф:</b> −{notice.penalty}
                    </div>
                  )}
                  {notice.goldenKon && (
                    <div className="tt-redeal-line">
                      <b>Золотой кон:</b> ×{notice.multiplier ?? 2}
                    </div>
                  )}
                  {notice.writeOffCount !== undefined && (
                    <div className="tt-redeal-line">
                      <b>Росписи:</b> {notice.writeOffCount}
                      {notice.writeOffLimit ? ` из ${notice.writeOffLimit}` : ''}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="tt-redeal-line">
                    <b>{notice.automatic ? 'Игрок' : 'Попросил'}:</b> {notice.requesterName}
                  </div>
                  <div className="tt-redeal-line">
                    <b>Причина:</b> {notice.reason}
                  </div>
                  {notice.cards.length > 0 && (
                    <>
                      <div className="tt-redeal-cards-label">
                        {notice.cardsKind === 'talon' ? 'Прикуп' : 'Рука игрока'}
                      </div>
                      <div className="tt-redeal-cards">
                        {notice.cards.map((card, index) => (
                          <div className="tt-redeal-card-wrap" key={`${card.suit}-${card.rank}-${index}`}>
                            {cardView(card, 'tt-redeal-card')}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
      <header className="tt-topbar">
        <div className="tt-brand">
          <div className="tt-brand-mark">1000</div>
          <div>
            <div className="tt-brand-name">Тысяча</div>
            <div className="tt-brand-sub">игра с ботами</div>
          </div>
        </div>

        <div className="tt-hud">
          {gameState.goldenKon && (
            <div className="tt-chip tt-chip-bid" data-golden-kon="1" title="Золотой кон: очки, болты и росписи удваиваются">
              <span>Золотой кон</span>
              <b>×{gameState.rules?.goldenKonMultiplier ?? 2}</b>
              <small>
                {gameState.goldenKonRound ?? 1}/{gameState.rules?.goldenKonRounds ?? 3}
                {gameState.goldenKonSuccess ? ' · заказ взят' : ''}
              </small>
            </div>
          )}
          <div className="tt-chip"><span>Фаза</span><b>{PHASE_RU[gameState.phase] || gameState.phase}</b></div>
          {gameState.trumpSuit && (
            <div className="tt-chip tt-chip-trump">
              <span>Козырь</span>
              <b className="tt-suit-red">{suitSym(gameState.trumpSuit)}</b>
              <small>{trumpDeclarer?.nickname || '—'}</small>
            </div>
          )}
          {gameState.bid > 0 && (
            <div className="tt-chip tt-chip-bid tt-chip-deal">
              <span>{gameState.phase === 'bidding' ? 'Заявка' : 'Заказ'}</span><b>{gameState.bid}</b>
              <small>{gameState.players.find(p => p.id === gameState.bidderId)?.nickname || '—'}</small>
            </div>
          )}
        </div>

        <div className="tt-actions">
          <button className="tt-btn" onClick={() => setDrawer('trick')}>Взятка</button>
          <button className="tt-btn tt-btn-score" onClick={() => setDrawer('score')}>Счёт</button>
          <button className="tt-btn" onClick={() => setDrawer('rules')}>Правила</button>
          {onOpenRecovery && (
            <button
              className="tt-btn"
              title="Ссылка, чтобы продолжить партию на другом устройстве"
              onClick={onOpenRecovery}
            >Ссылка</button>
          )}
          <button className="tt-btn tt-btn-lobby" onClick={onExit}>Новая партия</button>
        </div>

        {/* Крупная строка статуса для компактной раскладки: чей заказ и чей козырь. */}
        <div className="tt-status-row">
          {gameState.bid > 0 && (
            <div className="tt-status-pill tt-status-bid" data-status="bid">
              <span>{gameState.phase === 'bidding' ? 'Заявка' : 'Заказ'}</span>
              <b>{gameState.bid}</b>
              <em>· {gameState.players.find(p => p.id === gameState.bidderId)?.nickname || '—'}</em>
            </div>
          )}
          {gameState.trumpSuit && (
            <div className="tt-status-pill tt-status-trump" data-status="trump">
              <span>Козырь</span>
              <b>{suitSym(gameState.trumpSuit)}</b>
              <em>· {trumpDeclarer?.nickname || '—'}</em>
            </div>
          )}
        </div>

        {/*DOM-контракт для автопилота: он ищет Phase:, Round:, Trump: и Tricks: в тексте страницы.*/}
        <div className="tt-sr">
          Phase: {gameState.phase} · Round {gameState.roundNumber} ·
          Trump: {gameState.trumpSuit ? `${suitSym(gameState.trumpSuit)} ${gameState.trumpSuit}` : ''} ·
          Tricks: {gameState.players.reduce((sum, p) => sum + (p.tricksWon || 0), 0)}
        </div>
      </header>

      <main className="tt-stage" ref={stageRef}>
        <section className="tt-felt" data-phase={gameState.phase}>
          <div className="tt-watermark">1000</div>
          <div className="tt-ring" />

          <div className="tt-talon">
            <div className="tt-card-back tt-talon-card">1000</div>
            <div className="tt-talon-caption">
              <span>Прикуп</span>
              {gameState.trumpSuit && (
                <span className="tt-trump-pill">
                  {suitSym(gameState.trumpSuit)} козырь
                  {trumpDeclarer ? ` · ${shortName(trumpDeclarer.nickname)}` : ''}
                </span>
              )}
            </div>
          </div>

          {seatPanel(leftOpponent, 'left')}
          {seatPanel(rightOpponent, 'right')}
          {gameState.players.length > 3 && seatPanel(thirdOpponent, 'extra')}
          {seatPanel(currentPlayer, 'self')}

          <div className="tt-zones" data-phase={gameState.phase} data-showing-last-trick={showLastTrick ? '1' : '0'}>
            {showLastTrick ? trickZonesView() : zonesView()}
          </div>
          {!compactLayout && <div className="tt-dock">{dockView()}</div>}

          {/* Совместимость с автопилотом: разбор текущей взятки по DOM */}
          <div className="tt-sr">
            <h3>Current Trick</h3>
            <div>
              {gameState.currentTrick.map((c: any, i: number) => (
                <div key={i}>{c.card.rank}{suitSym(c.card.suit)}</div>
              ))}
            </div>
          </div>
        </section>

        <aside className="tt-scoreboard">
          <section className="tt-panel-card">
            <div className="tt-panel-head">
              <div><div className="tt-eyebrow">счёт партии</div><h3>Кто где</h3></div>
              <span className="tt-target-chip">до 1000</span>
            </div>
            {standingsView()}
          </section>
          <section className="tt-panel-card tt-rounds-card">
            <div className="tt-panel-head">
              <div><div className="tt-eyebrow">нарастающий итог</div><h3>История раундов</h3></div>
              <span className="tt-live-chip"><i />live</span>
            </div>
            {roundsView()}
          </section>
        </aside>
      </main>

      <div className="tt-bottom">
        {compactLayout && <div className="tt-dock tt-dock-bottom">{dockView()}</div>}
        <footer className="tt-hand-zone">
        <div className="tt-hand-head">
          <div className="tt-hand-title">
            Ваша рука <span>{visibleHand.length} карт</span>
          </div>
          <div className="tt-hand-tools">
            <button
              className="tt-seg"
              onClick={toggleHandOrder}
              title="Порядок карт в мастях: от младшей к старшей или наоборот"
            >
              {handOrder === 'asc' ? '9 → A' : 'A → 9'}
            </button>
            <span className="tt-hand-state">
              {gameState.phase === 'trick_playing'
                ? isCurrentPlayer ? 'можно ходить' : 'ход соперника'
                : gameState.phase === 'give_cards' ? 'выберите карту для сноса'
                  : PHASE_RU[gameState.phase] || gameState.phase}
            </span>
          </div>
        </div>
        <div
          className="tt-hand"
          data-hand-row
          data-rows={handRowLayouts.length}
          data-overlap={handHasOverlap ? '1' : '0'}
          ref={handRef}
        >
          {handRowLayouts.map((row, rowIndex) => (
            <div
              className="tt-hand-row"
              key={rowIndex}
              data-overlap={row.overlap > 0.5 ? '1' : '0'}
              style={{ ['--tt-row-overlap' as any]: `${row.overlap}px` }}
            >
              {row.groups.map((group, groupIndex) => (
                <div className="tt-hand-suit" key={groupIndex}>
          {group.map(({ card, index }) => {
            const assigned = Object.values(giveAssignments).some((c: any) => sameCard(c, card))
            const pending = sameCard(pendingGiveCard, card)
            const inGivePhase = gameState.phase === 'give_cards' && isCurrentPlayer
            const inTrickPhase = gameState.phase === 'trick_playing' && isCurrentPlayer
            const legalInTrick = !inTrickPhase || legalTrickCards.some((c) => sameCard(c, card))
            const playable = isCurrentPlayer &&
              (gameState.phase === 'give_cards' || (inTrickPhase && legalInTrick))
            const suitStart = index > 0 && visibleHand[index - 1].suit !== card.suit
            return (
              <button
                key={index}
                data-hand-card={`${card.rank}${card.suit}`}
                data-assigned={assigned ? '1' : '0'}
                data-legal={inTrickPhase ? (legalInTrick ? '1' : '0') : undefined}
                disabled={!playable}
                title={inTrickPhase && !legalInTrick ? 'Нужно ходить в масть (или козырь), если они есть' : undefined}
                className={[
                  'tt-card',
                  'tt-hand-card',
                  `suit-${card.suit}`,
                  playable ? 'is-playable' : 'is-locked',
                  assigned ? 'is-assigned' : '',
                  pending ? 'is-pending' : '',
                  suitStart ? 'is-suit-start' : ''
                ].filter(Boolean).join(' ')}
                onClick={() => {
                  if (inGivePhase) pickGiveCard(card)
                  else if (gameState.phase === 'trick_playing' && isCurrentPlayer) handlePlayCard(card)
                }}
              >
                <span className="tt-corner"><b>{card.rank}</b><i>{suitSym(card.suit)}</i></span>
                <span className="tt-big-suit">{suitSym(card.suit)}</span>
                <span className="tt-corner tt-corner-b"><b>{card.rank}</b><i>{suitSym(card.suit)}</i></span>
                <span className="tt-pt">{card.value}pt</span>
              </button>
            )
          })}
                </div>
              ))}
            </div>
          ))}
        </div>
        </footer>
      </div>

      {drawer && (
        <aside className="tt-drawer">
          <div className="tt-drawer-backdrop" onClick={() => setDrawer(null)} />
          <div className="tt-drawer-panel">
            <div className="tt-drawer-head">
              <div>
                <div className="tt-eyebrow">стол · партия</div>
                <h3>{drawer === 'score' ? 'Счёт и история' : drawer === 'trick' ? 'Последняя взятка' : 'Правила партии'}</h3>
              </div>
              <button className="tt-icon-x" onClick={() => setDrawer(null)} aria-label="Закрыть">×</button>
            </div>
            <div className="tt-drawer-tabs">
              <button className={`tt-drawer-tab ${drawer === 'score' ? 'is-active' : ''}`} onClick={() => setDrawer('score')}>Счёт</button>
              <button className={`tt-drawer-tab ${drawer === 'trick' ? 'is-active' : ''}`} onClick={() => setDrawer('trick')}>Взятка</button>
              <button className={`tt-drawer-tab ${drawer === 'rules' ? 'is-active' : ''}`} onClick={() => setDrawer('rules')}>Правила</button>
            </div>
            {drawer === 'score' ? (
              <>
                <p className="tt-drawer-lead">Текущий счёт и последние раунды. На широком экране эта панель видна постоянно.</p>
                {standingsView()}
                <div className="tt-drawer-rounds">{roundsView()}</div>
              </>
            ) : drawer === 'trick' ? (
              <>
                <p className="tt-drawer-lead">
                  Последняя завершённая взятка. Её можно посмотреть в любой момент раунда — даже когда уже идёт следующий раунд.
                </p>
                {latestTrickView ? (
                  <LastTrickView
                    trick={latestTrickView.trick}
                    players={gameState.players}
                    meId={meId}
                    roundNumber={latestTrickView.roundNumber}
                    trickNumber={latestTrickView.trickNumber}
                    isPreviousRound={latestTrickView.isPreviousRound}
                  />
                ) : (
                  <div className="tt-empty">Взяток ещё не было</div>
                )}
              </>
            ) : (
              <>
                <div className="tt-redeal-pref tt-design-pref">
                  <label className="tt-redeal-pref-label" htmlFor="tt-design-select">
                    Оформление стола
                  </label>
                  <select
                    id="tt-design-select"
                    className="tt-select tt-redeal-pref-select"
                    value={design}
                    onChange={e => {
                      const value = e.target.value
                      if (isTableDesign(value) && onDesignChange) {
                        onDesignChange(value)
                      }
                    }}
                  >
                    {DESIGN_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <p className="tt-redeal-pref-hint">
                    «Компактный» — масштабируемый стол по эскизам для телефона (по умолчанию), «Новый» — современный стол.
                    Выбор сохраняется и применяется сразу.
                  </p>
                </div>
                <div className="tt-redeal-pref">
                  <label className="tt-redeal-pref-label" htmlFor="tt-redeal-notify-mode">
                    Уведомления о пересдаче и росписи
                  </label>
                  <select
                    id="tt-redeal-notify-mode"
                    className="tt-select tt-redeal-pref-select"
                    value={redealNotifyMode}
                    onChange={e => {
                      const value = e.target.value
                      if (
                        value === 'off' ||
                        value === 'auto' ||
                        value === 'manual'
                      ) {
                        changeRedealNotifyMode(value)
                      }
                    }}
                  >
                    {REDEAL_NOTIFICATION_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <p className="tt-redeal-pref-hint">
                    Показывает, кто попросил пересдачу и почему, а также кто расписался и на каких условиях.
                    Настройка только для вас: боты уведомлений не получают.
                  </p>
                </div>
                <p className="tt-drawer-lead">
                  Правила текущей партии. Изменить их можно только перед стартом — на экране настроек.
                </p>
                <GameRulesForm rules={rulesForm} onChange={handleRulesChange} disabled={!canEditRules} />
              </>
            )}
          </div>
        </aside>
      )}

      {finalWinner && (
        <div className="tt-final-backdrop">
          <div className="tt-final-card">
            <div className="tt-eyebrow">партия завершена</div>
            <h2>Победитель</h2>
            <div className="tt-final-winner">{finalWinner.nickname}</div>
            <div className="tt-final-score">{finalWinner.score} очков</div>
            <table className="tt-rounds-table">
              <thead><tr><th>#</th><th>Игрок</th><th>Очки</th></tr></thead>
              <tbody>
                {[...gameState.players].sort((a, b) => b.score - a.score).map((p, i) => (
                  <tr key={p.id} className={i === 0 ? 'is-final' : ''}>
                    <td>{i + 1}</td>
                    <td style={{ textAlign: 'right' }}>{p.nickname}</td>
                    <td>{p.score}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="tt-final-actions">
              <button className="tt-btn" onClick={onExit}>Новая партия</button>
              <button className="tt-action tt-action-gold" onClick={onExit}>Вернуться к настройкам</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
