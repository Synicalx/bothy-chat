// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useState, type FormEvent } from 'react';
import type { CreateChannelRequest, PatchChannelRequest } from '@bothy/shared';
import {
  CHANNEL_NAME_MAX_LENGTH,
  CHANNEL_NAME_MIN_LENGTH,
  CHANNEL_TOPIC_MAX_LENGTH,
} from '@bothy/shared/config';

import { EndpointValidationError } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import type { StoredChannel } from '../db/idb';
import { Dialog } from './Drawer';
import { FormError, TextField } from './Form';

type CreateInput = CreateChannelRequest;
type PatchInput = PatchChannelRequest;

function messageForError(error: unknown): string {
  if (error instanceof EndpointValidationError) {
    return 'Check the name and topic. Names use lowercase letters, digits, or dashes.';
  }
  if (error instanceof ApiClientError) {
    if (error.code === 'conflict') {
      return 'A channel with that name already exists.';
    }
    if (error.kind === 'network') {
      return "We couldn't reach the server. Check your connection and try again.";
    }
    if (error.code === 'unauthorized') {
      return 'Your session expired. Sign in again.';
    }
  }
  return "We couldn't save the channel. Try again.";
}

interface CreateDialogProps {
  readonly mode: 'create';
  readonly onClose: () => void;
  readonly onSubmit: (input: CreateInput) => Promise<void>;
}

interface EditDialogProps {
  readonly mode: 'edit';
  readonly channel: StoredChannel;
  readonly onClose: () => void;
  readonly onSubmit: (input: PatchInput) => Promise<void>;
}

type ChannelDialogProps = CreateDialogProps | EditDialogProps;

/**
 * The admin create/edit form. It is the only place that talks to the channel
 * endpoints; the caller refreshes the sync mirror after a successful save.
 */
export function ChannelDialog(props: ChannelDialogProps) {
  const editing = props.mode === 'edit';
  const { onClose } = props;

  const [name, setName] = useState(editing ? props.channel.name : '');
  const [topic, setTopic] = useState(editing ? (props.channel.topic ?? '') : '');
  const [position, setPosition] = useState(
    editing ? String(props.channel.position) : '0',
  );
  const [archived, setArchived] = useState(
    editing ? props.channel.archivedAt !== null : false,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);

    const trimmedTopic = topic.trim();
    const parsedPosition = Number.parseInt(position, 10);

    try {
      if (props.mode === 'create') {
        const input: CreateChannelRequest = {
          name,
          ...(trimmedTopic.length > 0 ? { topic: trimmedTopic } : {}),
        };
        await props.onSubmit(input);
      } else {
        if (!Number.isSafeInteger(parsedPosition) || parsedPosition < 0) {
          setError('Position must be a whole number, zero or greater.');
          return;
        }
        const input: PatchChannelRequest = {
          name,
          topic: trimmedTopic.length > 0 ? trimmedTopic : null,
          position: parsedPosition,
          archived,
        };
        await props.onSubmit(input);
      }
      onClose();
    } catch (submitError) {
      setError(messageForError(submitError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={editing ? `Edit ${props.channel.name}` : 'Create a channel'}
      onClose={onClose}
      initialFocusSelector="#channel-name"
      className="channel-dialog"
    >
      <form className="form" onSubmit={(event) => void handleSubmit(event)}>
        <TextField
          id="channel-name"
          label="Name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          hint={`${CHANNEL_NAME_MIN_LENGTH}–${CHANNEL_NAME_MAX_LENGTH} characters: lowercase letters, digits, or dashes.`}
          required
          autoComplete="off"
        />
        <TextField
          id="channel-topic"
          label="Topic (optional)"
          value={topic}
          onChange={(event) => setTopic(event.target.value)}
          hint={`Up to ${CHANNEL_TOPIC_MAX_LENGTH} characters.`}
          autoComplete="off"
        />
        {editing && (
          <>
            <TextField
              id="channel-position"
              label="Position"
              type="number"
              min={0}
              step={1}
              value={position}
              onChange={(event) => setPosition(event.target.value)}
            />
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={archived}
                onChange={(event) => setArchived(event.target.checked)}
              />
              Archived (read only)
            </label>
          </>
        )}

        {error !== null && <FormError>{error}</FormError>}

        <div className="form-actions">
          <button type="submit" disabled={busy}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Create channel'}
          </button>
          <button
            type="button"
            className="button-secondary"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
