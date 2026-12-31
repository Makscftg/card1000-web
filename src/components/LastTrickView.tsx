import type { PlayerState, Trick } from '../engine/types'

const SUIT_SYMBOL: Record<string, string> = {
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
  spades: '♠',
}

interface LastTrickViewProps {
  trick: Trick
  players: PlayerState[]
  meId: string
  roundNumber: number
  trickNumber: number
  isPreviousRound?: boolean
  totalTricks?: number
}

/** Компактная карточка одной завершённой взятки для drawer'а. */
export default function LastTrickView({
  trick,
  players,
  meId,
  roundNumber,
  trickNumber,
  isPreviousRound = false,
  totalTricks = 8,
}: LastTrickViewProps) {
  const winner = players.find((player) => player.id === trick.winnerId)
  const marriageOwner = trick.marriageBonusOwnerId
    ? players.find((player) => player.id === trick.marriageBonusOwnerId)
    : undefined

  return (
    <section
      className={`tt-lasttrick ${isPreviousRound ? 'is-previous' : ''}`}
      data-last-trick={`${roundNumber}-${trickNumber}`}
      data-last-trick-round-kind={isPreviousRound ? 'previous' : 'current'}
    >
      <div className="tt-lasttrick-head">
        <span className="tt-lasttrick-title">
          {isPreviousRound ? 'Прошлый раунд' : 'Текущий раунд'} · раунд {roundNumber}
        </span>
        <span className="tt-lasttrick-sub">Взятка {trickNumber} из {totalTricks}</span>
      </div>
      <div className="tt-lasttrick-result">
        <span>
          Забирает <b>{winner?.nickname || '—'}</b>
        </span>
        <span className="tt-lasttrick-points">{trick.points} очков</span>
      </div>
      {!!trick.marriagePoints && trick.marriagePoints > 0 && (
        <div className="tt-lasttrick-marriage">
          Марьяж: {marriageOwner?.nickname || '—'} +{trick.marriagePoints} очков
        </div>
      )}
      <ol className="tt-lasttrick-cards">
        {trick.cards.map((item, index) => {
          const player = players.find((p) => p.id === item.playerId)
          const isWinner = item.playerId === trick.winnerId
          const who = item.playerId === meId ? 'Вы' : (player?.nickname || '—')
          const tag = index === 0 ? 'заход' : isWinner ? 'забирает' : ''
          return (
            <li
              key={`${item.playerId}-${item.card.suit}-${item.card.rank}-${index}`}
              className={`tt-lasttrick-item ${isWinner ? 'is-winner' : ''}`}
            >
              <span className="tt-lasttrick-who" title={who}>{who}</span>
              <div className={`tt-card suit-${item.card.suit} tt-lasttrick-card`}>
                <span className="tt-corner">
                  <b>{item.card.rank}</b>
                  <i>{SUIT_SYMBOL[item.card.suit]}</i>
                </span>
                <span className="tt-big-suit">{SUIT_SYMBOL[item.card.suit]}</span>
                <span className="tt-corner tt-corner-b">
                  <b>{item.card.rank}</b>
                  <i>{SUIT_SYMBOL[item.card.suit]}</i>
                </span>
              </div>
              <span className="tt-lasttrick-tag">{tag}</span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
