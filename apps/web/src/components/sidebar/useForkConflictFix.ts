import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  ThreadId,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import type { ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProjects, readThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "../../types";

type ConflictedState = Extract<ForkUpdateState, { _tag: "Conflicted" }>;

const FIX_THREAD_KEY = "t3code:fork-conflict-thread";
const FixThread = Schema.NullOr(Schema.Struct({ threadId: ThreadId, tag: Schema.String }));

function buildFixPrompt({ tag, repoPath, mergeRef, files }: ConflictedState): string {
  return [
    mergeRef === tag
      ? `Merging the upstream release \`${tag}\` into this fork stopped on conflicts. The merge is still in progress in \`${repoPath}\`.`
      : `Merging \`${mergeRef}\`, this fork's work pushed from another device, stopped on conflicts while updating to the upstream release \`${tag}\`. The merge is still in progress in \`${repoPath}\`.`,
    "",
    "Conflicted files:",
    ...files.map((file) => `- \`${file}\``),
    "",
    `1. Resolve every conflict and keep what both sides intend: the changes already in this checkout (\`git log --no-merges ${mergeRef}..HEAD\`) and \`${mergeRef}\`.`,
    "2. Run `vp i`, then `vp run check`, then the tests for the code you touched. Also fix fork code that the merge broke without a Git conflict, such as an import that the other side removed.",
    "3. When those pass, stage your changes and finish the merge with `git commit --no-edit`. Do this last: the app pushes the merge to `origin/fork` and starts building as soon as it is committed.",
    "",
    "Do not push, abort the merge, or build the app yourself. If a conflict needs a product decision, ask me before you commit. End with a short summary of what you kept from each side.",
  ].join("\n");
}

function newThreadDefaults(environmentId: EnvironmentId, project: EnvironmentProject) {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const providers = config?.providers ?? [];
  const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
  const { stickyActiveProvider, stickyModelSelectionByProvider } = useComposerDraftStore.getState();
  const lastUsed: ModelSelection | undefined =
    stickyActiveProvider === null
      ? undefined
      : stickyModelSelectionByProvider[stickyActiveProvider];
  const { selection } = resolveNewThreadModelSelection({
    defaultSelection:
      projectSettings.defaultModelSelection ??
      lastUsed ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: Date.now(),
  });
  return { modelSelection: selection, runtimeMode: projectSettings.defaultRuntimeMode };
}

/**
 * Hands a stopped fork merge to an agent, always in the same thread of the fork's project. A
 * thread that was archived or deleted is replaced by a new one.
 */
export function useForkConflictFix(): (state: ConflictedState) => Promise<void> {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  return async (state) => {
    const project = readProjects().find(
      (candidate) =>
        candidate.environmentId === environmentId &&
        candidate.workspaceRoot === state.repoPath &&
        !candidate.archivedAt,
    );
    if (environmentId === null || project === undefined) {
      throw new Error(gt`Add ${{ repoPath: state.repoPath }} as a project first.`);
    }
    const open = (threadId: ThreadId) =>
      navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      });
    const { modelSelection, runtimeMode } = newThreadDefaults(environmentId, project);
    const createdAt = new Date().toISOString();
    const turn = {
      message: {
        messageId: newMessageId(),
        role: "user" as const,
        text: buildFixPrompt(state),
        attachments: [],
      },
      runtimeMode,
      interactionMode: DEFAULT_INTERACTION_MODE,
      createdAt,
    };

    const saved = readLocalStorageValue(FIX_THREAD_KEY, null, FixThread);
    if (saved !== null) {
      const shell = readThreadShell(scopeThreadRef(environmentId, saved.threadId));
      if (shell?.runtime?.activeRunId) {
        await open(saved.threadId);
        return;
      }
      const sent = await startTurn({
        environmentId,
        input: {
          ...turn,
          threadId: saved.threadId,
          // Another release's merge does not need the last one's conversation.
          freshContext: saved.tag !== state.tag,
          dispatchMode: "start",
        },
      });
      if (sent._tag === "Success") {
        writeLocalStorageValue(
          FIX_THREAD_KEY,
          { threadId: saved.threadId, tag: state.tag },
          null,
          FixThread,
        );
        await open(saved.threadId);
        return;
      }
      // The message may have landed, so a new thread could put two agents on one merge.
      if (isAtomCommandOutcomeUnknown(sent) || isAtomCommandInterrupted(sent)) {
        throw squashAtomCommandFailure(sent);
      }
    }

    if (modelSelection === null) throw new Error(gt`Set up a provider first.`);
    const threadId = newThreadId();
    const created = await startTurn({
      environmentId,
      input: {
        ...turn,
        threadId,
        modelSelection,
        bootstrap: {
          createThread: {
            projectId: project.id,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- stored on the server as the thread title, shared by every viewer
            title: "Merge conflict fixes",
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
      },
    });
    if (created._tag === "Failure") throw squashAtomCommandFailure(created);
    writeLocalStorageValue(FIX_THREAD_KEY, { threadId, tag: state.tag }, null, FixThread);
    await open(threadId);
  };
}
