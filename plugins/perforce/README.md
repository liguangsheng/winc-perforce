# Perforce

[中文](README.zh-CN.md)

Lists the pending changelists of a Perforce workspace in the sidebar and shows the changes of a file in Winc's diff view when you click it. Works for local folders and folders on SSH hosts.

- **Pending changelists**: files that are checked out are compared with the synced revision. Shelved files are listed below their changelist and compared with the revision they are based on.
- **Switch workspace**: click the workspace name at the top of the sidebar to choose from all of your workspaces. Opening another folder goes back to the workspace of that folder.
- **Show by number**: the magnifier opens any changelist, including submitted ones and files shelved by others.
- **Workspace files** show unsaved changes and can be edited on the right side of the diff. Submitted and shelved revisions are read-only.

The plugin only runs p4 queries, besides logging in and trusting a fingerprint. It never checks out, submits or changes a file.

## Aligned diffs

In Winc, open Settings › Git › Diff and Blame and turn on “Align Unchanged Lines” (`editor.diffAlignUnchanged`, off by default). In side-by-side diffs, Winc leaves space on the shorter side of each change and keeps the original line numbers and change counts.

This setting also applies to Perforce and replaces the plugin's “Align Both Sides of Diffs” option. Winc versions without this setting, including `0.3.1031-nightly.3` and `nightly.4`, still show regular diffs.

## Requirements

- Winc 0.3.1031-nightly.3 or later. Earlier versions do not support code plugins. For example, 0.3.1030 reports that "type" is "code", expected "declarative".
- The Perforce command-line client `p4`. For a remote folder, install it on the remote host.
- Node.js 22.18 or later on the computer that runs Winc.

The plugin uses your existing P4CONFIG, environment and `p4 set` configuration. Environment variables that an SSH host sets only in interactive shells are not visible to it. Enter the server, user and workspace in the plugin's settings in that case.

## Permissions

- Run `p4` and the plugin's own Node process.
- Access all files: a Perforce workspace is often larger than the opened folder, and showing a diff needs to read checked out files outside it. The plugin never writes files.

## "Permission doesn't cover" after an update

When an update changes the command that starts the plugin, you need to allow it again. Until then the sidebar icon is gone and Settings shows "main: Permission doesn't cover node …". Open Settings › Plugins › Installed › Perforce and restore two permissions from the ··· menu on the right:

- Restore Permission: Start `node <plugin folder>/main.mts`
- Restore Permission: Start the plugin's main process, including its declared automatic triggers

The message stays until both are restored.
