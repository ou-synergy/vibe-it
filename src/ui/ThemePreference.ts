/**
 * One theme for VS Code, Vibe-It Studio, Publish & Review, and annotation dialogs.
 * No independent light/dark CSS preference is persisted in workspace state.
 * Existing workbench.colorTheme and optional preferred themes belong to VS Code.
 */
import * as vscode from 'vscode';

const LAST_NON_LIGHT_THEME = 'vibeit.appearance.previousNonLightTheme';
const DEFAULT_LIGHT = 'Default Light Modern';
const DEFAULT_DARK = 'Default Dark Modern';

export function isLightTheme(): boolean {
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
}

export async function setLightThemeForVSCode(context: vscode.ExtensionContext, enable: boolean): Promise<boolean> {
  if (enable === isLightTheme()) { return true; }
  const workbench = vscode.workspace.getConfiguration('workbench');
  const inspection = workbench.inspect<string>('colorTheme');
  if (inspection?.workspaceValue !== undefined || inspection?.workspaceFolderValue !== undefined) {
    void vscode.window.showWarningMessage(
      'This workspace overrides the VS Code color theme. Change workbench.colorTheme in Workspace Settings first; Vibe-It will follow the selected theme.'
    );
    return false;
  }
  if (vscode.workspace.getConfiguration('window').get<boolean>('autoDetectColorScheme', false)) {
    void vscode.window.showWarningMessage(
      'VS Code is set to follow the system color theme. Turn off Window: Auto Detect Color Scheme before switching themes manually.'
    );
    return false;
  }
  if (enable) {
    const response = await vscode.window.showInformationMessage(
      'Switch all of VS Code to a light theme? This changes your user color theme, including the editor and other extensions. You can change it again in VS Code at any time.',
      { modal: true },
      'Switch to Light'
    );
    if (response !== 'Switch to Light') { return false; }
    const previous = workbench.get<string>('colorTheme');
    if (previous && previous !== DEFAULT_LIGHT) {
      await context.globalState.update(LAST_NON_LIGHT_THEME, previous);
    }
  }

  const target = enable
    ? (workbench.get<string>('preferredLightColorTheme') || DEFAULT_LIGHT)
    : (context.globalState.get<string>(LAST_NON_LIGHT_THEME) ||
        workbench.get<string>('preferredDarkColorTheme') || DEFAULT_DARK);
  try {
    await workbench.update('colorTheme', target, vscode.ConfigurationTarget.Global);
    return true;
  } catch (error) {
    void vscode.window.showErrorMessage(`Vibe-It: Could not change the VS Code color theme: ${String(error)}`);
    return false;
  }
}
