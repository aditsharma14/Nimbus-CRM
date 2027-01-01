// Whose tasks and which: "My tasks" and "Everyone" are one click each; the lists pick a colleague or a status.
import { Button } from '../../components/ui/Button.jsx'
import { Select } from '../../components/ui/Select.jsx'
import { useMembers } from '../../pickerData.js'

/** @param {{ userId: string, chosen: { status: string, assignee: string }, onChange: (name: string, value: string) => void }} props */
export function TaskFilters({ userId, chosen, onChange }) {
  const { data: members = [] } = useMembers()
  const toggle = (value, label) => (
    <Button
      variant={chosen.assignee === value ? 'primary' : 'secondary'}
      aria-pressed={chosen.assignee === value}
      onClick={() => onChange('assignee', value)}
    >
      {label}
    </Button>
  )
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {toggle('me', 'My tasks')}
      {toggle('all', 'Everyone')}
      <div className="w-44">
        <Select aria-label="Assignee" value={chosen.assignee} onChange={(e) => onChange('assignee', e.target.value)}>
          <option value="me">Me</option>
          <option value="all">Everyone</option>
          {members
            .filter((member) => String(member._id) !== userId)
            .map((member) => (
              <option key={member._id} value={member._id}>
                {member.name}
              </option>
            ))}
        </Select>
      </div>
      <div className="w-36">
        <Select aria-label="Status" value={chosen.status} onChange={(e) => onChange('status', e.target.value)}>
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="all">All statuses</option>
        </Select>
      </div>
    </div>
  )
}
