import type { Component } from "vue";
import {
  AffiliateIcon,
  ChartBarIcon,
  CodeIcon,
  FolderSparkleIcon,
  GitBranchIcon,
  ListDetailsIcon,
  MicrophoneIcon,
  PaletteIcon,
  PuzzleIcon,
  ScreenshotIcon,
  SettingsIcon,
  PilotIcon,
  TerminalIcon,
  UserIcon,
  VolumeIcon,
  WorldIcon,
} from "../shared/icons/app-icons";
import type { HarnessProvider } from "@workspace/core/contracts";

export type SettingsTab =
  | "usage"
  | "browser"
  | "coding"
  | "workflows"
  | "cursor"
  | "antigravity"
  | "appearance"
  | "appshots"
  | "claude-code"
  | "codex"
  | "connections"
  | "general"
  | "integrations"
  | "plugins"
  | "skills"
  | "personalization"
  | "git"
  | "voice"
  | "pilot"
  | "dictation";
type SettingsDestination = {
  id: SettingsTab;
  labelKey: string;
  group: "app" | "agents" | "workspace";
  icon?: Component;
  provider?: HarnessProvider;
  aliases: string;
};

// Settings navigation and command search share labels and host availability.
const settingsDestinations: readonly SettingsDestination[] = [
  {
    id: "general",
    labelKey: "surface.settingsSidebar.general",
    group: "app",
    icon: SettingsIcon,
    aliases:
      "preferences follow-up celebrations source folder background sleep permissions accessibility",
  },
  {
    id: "usage",
    labelKey: "analytics.title",
    group: "app",
    icon: ChartBarIcon,
    aliases:
      "analytics statistics turns tokens speed provider model performance activity heatmap",
  },
  {
    id: "appearance",
    labelKey: "surface.settingsSidebar.appearance",
    group: "app",
    icon: PaletteIcon,
    aliases: "theme color light dark font typography text size",
  },
  { id: "browser", labelKey: "surface.browserExtensions.browser", group: "app", icon: WorldIcon, aliases: "extensions password managers bitwarden 1password browser install website tools webmcp permissions access sites" },
  { id: "dictation", labelKey: "dictation.title", group: "app", icon: MicrophoneIcon, aliases: "speech transcription microphone openai api key engine" },
  { id: "pilot", labelKey: "pilot.title", group: "app", icon: PilotIcon, aliases: "voice assistant commands hands free realtime openai api key" },
  {
    id: "voice",
    labelKey: "surface.settingsSidebar.voice",
    group: "app",
    icon: VolumeIcon,
    aliases: "speech spoken announcements narration mute audio",
  },
  {
    id: "personalization",
    labelKey: "surface.instructionSettings.personalization",
    group: "app",
    icon: UserIcon,
    aliases: "instructions AGENTS.md CLAUDE.md personal preferences",
  },
  {
    id: "appshots",
    labelKey: "surface.settingsSidebar.appshots",
    group: "app",
    icon: ScreenshotIcon,
    aliases: "appshots screenshots capture",
  },
  {
    id: "codex",
    labelKey: "surface.settingsSidebar.codex",
    group: "agents",
    provider: "codex",
    aliases: "openai engine provider login authentication",
  },
  {
    id: "claude-code",
    labelKey: "surface.settingsSidebar.claudeCode",
    group: "agents",
    provider: "claude",
    aliases: "anthropic engine provider login authentication",
  },
  { id: "cursor", labelKey: "cursor.name", group: "agents", provider: "cursor", aliases: "cursor engine provider login authentication" },
  {
    id: "antigravity",
    labelKey: "antigravity.name",
    group: "agents",
    provider: "antigravity",
    aliases: "google engine provider login authentication",
  },
  {
    id: "skills",
    labelKey: "surface.skills.title",
    group: "agents",
    icon: FolderSparkleIcon,
    aliases: "install skills packs sync shared github curated",
  },
  {
    id: "plugins",
    labelKey: "surface.settingsSidebar.plugins",
    group: "agents",
    icon: PuzzleIcon,
    aliases: "MCP tools extensions",
  },
  {
    id: "git",
    labelKey: "surface.instructionSettings.git",
    group: "workspace",
    icon: GitBranchIcon,
    aliases: "version control branches commit repository",
  },
  {
    id: "coding",
    labelKey: "surface.settingsCodingPanel.title",
    group: "workspace",
    icon: CodeIcon,
    aliases: "display name plan mode diff files visualization treemap lockfiles",
  },
  {
    id: "workflows",
    labelKey: "workflows.title",
    group: "workspace",
    icon: ListDetailsIcon,
    aliases: "delegation fork handoff worktree instructions",
  },
  {
    id: "integrations",
    labelKey: "surface.settingsSidebar.integrations",
    group: "workspace",
    icon: AffiliateIcon,
    aliases: "github work providers issues",
  },
  {
    id: "connections",
    labelKey: "surface.settingsSidebar.connections",
    group: "workspace",
    icon: TerminalIcon,
    aliases: "ssh remote hosts servers",
  },
];
export function settingsTabForProvider(provider: HarnessProvider): SettingsTab | undefined {
  return settingsDestinations.find(destination => destination.provider === provider)?.id;
}

export function availableSettingsDestinations(context: {
  desktop?: boolean;
  embeddedBrowser?: boolean;
  appshots: boolean;
  availableProviders: readonly HarnessProvider[];
}): SettingsDestination[] {
  return settingsDestinations.filter(
    (destination) =>
      (destination.id !== "pilot" || context.desktop === true) &&
      (destination.id !== "browser" || context.embeddedBrowser === true) &&
      (destination.id !== "appshots" || context.appshots) &&
      (destination.id !== "cursor" || context.availableProviders.includes("cursor")) &&
      (destination.id !== "antigravity" ||
        context.availableProviders.includes("antigravity")),
  );
}
