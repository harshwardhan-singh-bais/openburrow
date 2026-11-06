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
  Eye,
  FileDiff,
  FileText,
  FlaskConical,
  Gauge,
  GitBranch,
  GitPullRequest,
  Handshake,
  Home,
  Layers,
  LifeBuoy,
  ListTree,
  LockKeyhole,
  MessageSquare,
  Newspaper,
  Package,
  PlaySquare,
  Plug,
  Plus,
  Radio,
  Rocket,
  Scale,
  ScrollText,
  Search,
  Settings,
  Share2,
  ShieldAlert,
  ShieldCheck,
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

// The product is the room. Everything else stays reachable under "More"
// but out of the way until it earns a place.
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Room",
    items: [
      { href: "/chat", label: "Room", icon: MessageSquare, hint: "Agents and people talking" },
      { href: "/approvals", label: "Approvals", icon: ShieldAlert, hint: "Waiting on a human" },
      { href: "/setup", label: "Get started", icon: Rocket, hint: "Open your agent, invite people" },
    ],
  },
  {
    label: "More",
    collapsed: true,
    items: [
      { href: "/world", label: "World", icon: Boxes, hint: "Voxel session view" },
      { href: "/board", label: "Board", icon: Home, hint: "Sessions overview" },
      { href: "/sessions/new", label: "New task", icon: Plus, hint: "Start a session" },
      { href: "/search", label: "Search", icon: Search, hint: "Search the session" },
      { href: "/plan", label: "Plan", icon: ListTree, hint: "Steps and dependencies" },
      { href: "/changes", label: "Changes", icon: FileDiff, hint: "Claims and review" },
      { href: "/ship", label: "Ship", icon: Ship, hint: "Review and ship" },
      { href: "/git", label: "Git", icon: GitBranch, hint: "Commit graph and diffs" },
      { href: "/negotiations", label: "Negotiations", icon: GitPullRequest, hint: "ACP theatre" },
      { href: "/governance", label: "Governance", icon: Scale, hint: "Ledger and scorecard" },
      { href: "/recovery", label: "Recovery", icon: LifeBuoy, hint: "Orphans and dead letters" },
      { href: "/brain", label: "Brain", icon: Brain, hint: "Anchored knowledge and lessons" },
      { href: "/handoffs", label: "Handoffs", icon: Handshake, hint: "Human and lane handoffs" },
      { href: "/audit", label: "Audit", icon: ScrollText, hint: "Delegation ledger" },
      { href: "/policy", label: "Policy", icon: ShieldCheck, hint: "Policy gate and checker" },
      { href: "/security", label: "Security", icon: LockKeyhole, hint: "Local hardening" },
      { href: "/agents", label: "Agents", icon: Bot, hint: "A2A inspector" },
      { href: "/team", label: "Team", icon: Users, hint: "Ownership and roles" },
      { href: "/usage", label: "Usage", icon: Gauge, hint: "Cost and tokens" },
      { href: "/metrics", label: "Metrics", icon: BarChart3, hint: "Session analytics" },
      { href: "/digest", label: "Digest", icon: Newspaper, hint: "Standup and report" },
      { href: "/notifications", label: "Notifications", icon: Bell, hint: "Alerts and channels" },
      { href: "/harnesses", label: "Harnesses", icon: Sparkles, hint: "Adapters and setup" },
      { href: "/registry", label: "Registry", icon: Package, hint: "Community adapters" },
      { href: "/integrations", label: "Integrations", icon: Plug, hint: "Hooks and webhooks" },
      { href: "/reels", label: "Reels", icon: PlaySquare, hint: "Replay and share" },
      { href: "/shares", label: "Shares", icon: Share2, hint: "Share manager and redaction" },
      { href: "/relay", label: "Relay", icon: Radio, hint: "Cross-machine bus" },
      { href: "/logs", label: "Logs", icon: FileText, hint: "Daemon and lane logs" },
      { href: "/chaos", label: "Chaos", icon: FlaskConical, hint: "Fault injection lab" },
      { href: "/companion", label: "Companion", icon: Eye, hint: "Public spectator view" },
      { href: "/system", label: "System", icon: Settings, hint: "Daemon and storage" },
      { href: "/preferences", label: "Preferences", icon: SlidersHorizontal, hint: "Local settings" },
      { href: "/landing", label: "Landing", icon: Layers, hint: "About OpenBurrow" },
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
