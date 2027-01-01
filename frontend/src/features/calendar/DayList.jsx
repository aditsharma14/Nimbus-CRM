// All of one day's events, behind "+N more". It stays open under the event's own dialog, so closing that returns here.
import { Modal } from '../../components/Modal.jsx'

export function DayList({ day, events, onOpen, onClose }) {
  const date = day?.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
  return (
    <Modal isOpen={Boolean(day)} onClose={onClose} title={`Events on ${date}`}>
      <ul className="space-y-1">
        {events.map((event) => (
          <li key={event._id}>
            <button
              type="button"
              onClick={() => onOpen(event)}
              className="flex min-h-touch w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-text/5"
            >
              <span className="shrink-0 text-muted">
                {new Date(event.startAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="min-w-0 truncate">{event.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
