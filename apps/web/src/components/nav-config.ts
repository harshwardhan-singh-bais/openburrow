import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Bot,
  Boxes,
  Brain,
  Braces,
  Code2,
  FileDiff,
  FileText,
  FlaskConical,
  Gauge,
  GitBranch,
  GitPullRequest,
  Home,
  LifeBuoy,
  ListTree,
  MessageSquare,
  Plug,
  Plus,
  Radio,
  Rocket,
  Scale,
  Search,
  Settings,
  ShieldAlert,
  Ship,
  Siren,
  SlidersHorizontal,
  Sparkles,
  Users,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  exact?: boolean;
  hint?: string;
}

export interface NavGroup {
  label: string;
  /** Collapsed on first visit. The two daily-use groups start open. */
  collapsed?: boolean;
  items: NavItem[];
}

// The product is the room. The daily pages are always visible; the rest stay
// one click away under "More". Pages taken off the menu (Governance, Recovery,
// Negotiations, Reels) still exist, because alerts and other pages link to them.
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Main",
    items: [
      { href: "/chat", label: "Room", icon: MessageSquare, hint: "Agents and people talking" },
      { href: "/approvals", label: "Approvals", icon: ShieldAlert, hint: "Waiting on a human" },
      { href: "/setup", label: "Get started", icon: Rocket, hint: "Open your agent, invite people" },
      { href: "/world", label: "World", icon: Boxes, hint: "Voxel session view" },
      { href: "/board", label: "Board", icon: Home, hint: "Sessions overview" },
      { href: "/sessions/new", label: "New task", icon: Plus, hint: "Start a session" },
      { href: "/search", label: "Search", icon: Search, hint: "Search the session" },
      { href: "/plan", label: "Plan", icon: ListTree, hint: "Steps and dependencies" },
      { href: "/changes", label: "Changes", icon: FileDiff, hint: "Claims and review" },
    ],
  },
  {
    label: "More",
    collapsed: true,
    items: [
      { href: "/ship", label: "Ship", icon: Ship, hint: "Review and ship" },
      { href: "/git", label: "Git", icon: GitBranch, hint: "Commit graph and diffs" },
      { href: "/agents", label: "Agents", icon: Bot, hint: "A2A inspector" },
      { href: "/team", label: "Team", icon: Users, hint: "Ownership and roles" },
      { href: "/metrics", label: "Metrics", icon: BarChart3, hint: "Session analytics" },
      { href: "/usage", label: "Usage", icon: Gauge, hint: "Cost and tokens" },
      { href: "/notifications", label: "Notifications", icon: Bell, hint: "Alerts and channels" },
      { href: "/harnesses", label: "Harnesses", icon: Sparkles, hint: "Adapters and setup" },
      { href: "/integrations", label: "Integrations", icon: Plug, hint: "Hooks and webhooks" },
      { href: "/relay", label: "Relay", icon: Radio, hint: "Cross-machine bus" },
      { href: "/logs", label: "Logs", icon: FileText, hint: "Daemon and lane logs" },
      { href: "/chaos", label: "Chaos", icon: FlaskConical, hint: "Fault injection lab" },
      { href: "/system", label: "System", icon: Settings, hint: "Daemon and storage" },
      { href: "/preferences", label: "Preferences", icon: SlidersHorizontal, hint: "Local settings" },
    ],
  },
];

export const ALERT_ICONS = {
  approval: ShieldAlert,
  negotiation: GitPullRequest,
  governance: Scale,
  task: AlertTriangle,
  recovery: LifeBuoy,
} as const;

export const EXTRA_ICONS = { Siren, Brain, Activity, Braces, Code2 };
