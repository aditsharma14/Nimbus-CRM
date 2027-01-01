// Task list over Activity resources of type=task, with the done/open toggle. Opens on my open tasks.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Circle } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { api } from '../../api/client.js'
import { DataTable } from '../../components/DataTable.jsx'
import { EditConflict } from '../../components/EditConflict.jsx'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { OwnerField } from '../../components/pickers.jsx'
import { Toast } from '../../components/Toast.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { useSession } from '../../context/useSession.js'
import { useCrudQuery, useDisclosure, useMutationError, usePaginationState } from '../../hooks.js'
import { canModifyRecord } from '../../lib/constants.js'
import { changedFields } from '../../lib/editConflict.js'
import { cn, formatDate } from '../../lib/utils.js'
import { idOf } from '../../pickerData.js'
import { taskSchema } from '../../schemas/activities.js'
import { useEditConflict } from '../../useEditConflict.js'
import { TaskFilters } from './TaskFilters.jsx'
import { useHiddenTaskNotice } from './useHiddenTaskNotice.js'
import { useTaskFilters } from './useTaskFilters.js'

const PRIORITY_VARIANT = { low: 'default', medium: 'warning', high: 'danger' }

function useToggleTaskStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id) => (await api.patch(`/activities/${id}/toggle-status`)).data.data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['activities'] }),
  })
}

export default function TasksPage() {
  const [editing, setEditing] = useState(null)
  const edit = useEditConflict({ editing, setEditing })
  const confirmDelete = useDisclosure()
  const { user, can } = useSession()
  const filters = useTaskFilters(user.id)
  const hiddenTask = useHiddenTaskNotice(user.id, filters)
  const { page, limit, setPage } = usePaginationState(filters.query)
  // Tasks belong to their assignee: members can only change their own.
  const canChange = (task) => canModifyRecord(user, task, 'assigneeId')
  const readOnly = Boolean(editing?._id) && !canChange(editing)

  const activities = useCrudQuery('activities')
  const { data, isLoading, isError } = activities.useList({ type: 'task', page, limit, ...filters.query })
  // Finishing the last task of a page empties it: step back, or there is no pager left to leave it with.
  if (page > 1 && data?.data.length === 0) setPage(page - 1)
  const myOpen = filters.chosen.assignee === 'me' && filters.chosen.status === 'open'
  const createTask = activities.useCreate()
  const updateTask = activities.useUpdate()
  const removeTask = activities.useRemove()
  const toggleStatus = useToggleTaskStatus()
  // Save fails inside the open dialog; delete (which closes it) and the row toggle fail on the page.
  const dialogError = useMutationError(createTask, updateTask)
  const pageError = useMutationError(removeTask, toggleStatus)

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm({ resolver: zodResolver(taskSchema) })

  const clearErrors = () => {
    edit.clear()
    dialogError.reset()
    pageError.reset()
  }
  const openCreate = () => {
    clearErrors()
    reset({ title: '', description: '', dueDate: '', priority: 'medium', assigneeId: user?.id ?? '' })
    setEditing({})
  }
  const openEdit = (task) => {
    clearErrors()
    reset({ ...task, dueDate: task.dueDate ? task.dueDate.slice(0, 10) : '', assigneeId: idOf(task.assigneeId) })
    setEditing(task)
  }
  const close = () => setEditing(null)

  const onSubmit = async (values) => {
    // An edit sends only the fields the user changed, with the updatedAt they saw: a stale save is a 409, never an overwrite.
    const changes = editing?._id ? changedFields(values, dirtyFields, editing) : { ...values, type: 'task' }
    try {
      if (editing?._id) {
        if (Object.keys(changes).length > 0)
          hiddenTask.check(
            await updateTask.mutateAsync({ id: editing._id, ...changes, ifUpdatedAt: editing.updatedAt }),
          )
      } else hiddenTask.check(await createTask.mutateAsync(changes))
      close()
    } catch (err) {
      edit.noteFailure(err, changes)
    }
  }

  const columns = [
    {
      key: 'status',
      header: '',
      render: (row) => (
        <button
          type="button"
          disabled={!canChange(row)}
          onClick={(e) => {
            e.stopPropagation()
            toggleStatus.mutate(row._id)
          }}
          aria-label={row.status === 'done' ? 'Mark as open' : 'Mark as done'}
          className="-m-3 inline-flex h-touch w-touch items-center justify-center text-muted hover:text-primary md:m-0 md:h-auto md:w-auto disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-muted"
        >
          {row.status === 'done' ? (
            <CheckCircle2 size={18} strokeWidth={1.75} className="text-success" />
          ) : (
            <Circle size={18} strokeWidth={1.75} />
          )}
        </button>
      ),
    },
    {
      key: 'title',
      header: 'Task',
      render: (row) => <span className={cn(row.status === 'done' && 'text-muted line-through')}>{row.title}</span>,
    },
    {
      key: 'priority',
      header: 'Priority',
      render: (row) => (row.priority ? <Badge variant={PRIORITY_VARIANT[row.priority]}>{row.priority}</Badge> : '—'),
    },
    { key: 'dueDate', header: 'Due', render: (row) => (row.dueDate ? formatDate(row.dueDate) : '—') },
    { key: 'assignee', header: 'Assignee', render: (row) => row.assigneeId?.name ?? 'You' },
  ]

  return (
    <div>
      <PageHeader title="Tasks" actions={<Button onClick={openCreate}>New task</Button>} />

      {!editing && <ErrorAlert message={pageError.message} />}
      <Toast {...hiddenTask.toast} />
      <TaskFilters
        userId={user.id}
        chosen={filters.chosen}
        onChange={(name, value) => filters.set({ [name]: value })}
      />

      <DataTable
        columns={columns}
        rows={data?.data ?? []}
        isLoading={isLoading}
        isError={isError}
        emptyTitle={myOpen ? 'No open tasks' : 'No tasks match these filters'}
        emptyDescription={
          myOpen
            ? 'Nothing open is assigned to you. Change the filters to see finished tasks or other people’s.'
            : 'Change the filters, or create a task.'
        }
        emptyAction={<Button onClick={openCreate}>Create your first task</Button>}
        onRowClick={openEdit}
        rowActionLabel="Edit"
        meta={data?.meta}
        onPageChange={setPage}
      />

      <Modal
        isOpen={Boolean(editing)}
        onClose={close}
        title={editing?._id ? 'Edit task' : 'New task'}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            {editing?._id && can('crm', 'delete') && (
              <Button variant="danger" onClick={confirmDelete.open}>
                Delete
              </Button>
            )}
            <Button
              type="submit"
              form="task-form"
              disabled={isSubmitting || readOnly}
              title={readOnly ? 'Only the assignee can edit this task' : undefined}
            >
              {editing?._id ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        {edit.conflict ? (
          <EditConflict
            resource="activities"
            id={editing._id}
            mine={edit.conflict.mine}
            onKeepMine={edit.keepMine}
            kept={edit.conflict.kept}
            onUseTheirs={(latest) => edit.useTheirs(latest, openEdit)}
          />
        ) : (
          <ErrorAlert message={dialogError.message} />
        )}
        <form id="task-form" onSubmit={handleSubmit(onSubmit)}>
          <FormField label="Title" error={errors.title}>
            <input className={inputClasses(errors.title)} {...register('title')} />
          </FormField>
          <FormField label="Description">
            <textarea rows={3} className={inputClasses(false)} {...register('description')} />
          </FormField>
          <FormField label="Due date">
            <input type="date" className={inputClasses(false)} {...register('dueDate')} />
          </FormField>
          <FormField label="Assignee" htmlFor="task-assignee">
            <OwnerField control={control} id="task-assignee" name="assigneeId" label="Assignee" />
          </FormField>
          <FormField label="Priority">
            <select className={inputClasses(false)} {...register('priority')}>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </FormField>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => {
          removeTask.mutate(editing._id)
          close()
        }}
        title="Delete this task?"
        description={`This will permanently remove "${editing?.title}".`}
        confirmLabel="Delete"
      />
    </div>
  )
}
