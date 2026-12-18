import { useAuth } from "@/_core/hooks/useAuth";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { useTheme } from "@/contexts/ThemeContext";
import { useIsMobile } from "@/hooks/useMobile";
import {
  Activity,
  Bot,
  ChevronDown,
  ClipboardList,
  FileBarChart,
  FileSpreadsheet,
  Flag,
  FolderKanban,
  Globe,
  History,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Moon,
  PanelLeft,
  CalendarClock,
  ReceiptText,
  Settings,
  Sun,
  Users,
  WalletCards,
} from "lucide-react";
import { CSSProperties, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";

const DREAM_TELCO_LOGO = "/dream-telco-logo.png";

type MenuItem = {
  icon: React.ElementType;
  label: string;
  path?: string;
  testerOnly?: boolean;
  leaderOnly?: boolean;
  staffOnly?: boolean;
  superOnly?: boolean;
  hqOnly?: boolean;
  children?: Array<{ label: string; path: string }>;
};

const menuItems: MenuItem[] = [
  { icon: LayoutDashboard, label: "Overview", path: "/" },
  { icon: Activity, label: "Daily reporting", path: "/daily" },
  { icon: WalletCards, label: "Payout control", path: "/payouts" },
  { icon: Users, label: "Roster & teams", path: "/roster" },
  { icon: Flag, label: "Targets", path: "/targets" },
  { icon: FolderKanban, label: "Projects", path: "/projects", hqOnly: true },
  { icon: ReceiptText, label: "Audit trail", path: "/audit" },
  { icon: Bot, label: "AI assistant", path: "/assistant" },
  { icon: History, label: "My history", path: "/history", testerOnly: true },
  { icon: History, label: "Team history", path: "/team-history", leaderOnly: true },
  {
    icon: Settings,
    label: "Profile settings",
    path: "/profile",
    testerOnly: true,
  },
  { icon: Users, label: "Admin dashboard", path: "/admin", staffOnly: true },
  { icon: Users, label: "User directory", path: "/users", staffOnly: true },
  { icon: CalendarClock, label: "Automation", path: "/automation", superOnly: true },
  { icon: Globe, label: "Regions & staff", path: "/regions", superOnly: true },
  {
    icon: MessageSquare, label: "Whitenoise", superOnly: true,
    children: [
      { label: "OTP per number", path: "/whitenoise/otp" },
      { label: "App usage", path: "/whitenoise/apps" },
      { label: "Tester totals", path: "/whitenoise/totals" },
    ],
  },
  { icon: MessageSquare, label: "SMS Gateway", path: "/bitswaresol", superOnly: true },
  { icon: FileBarChart, label: "Portal Reports", path: "/portal-reports", superOnly: true },
];
const SIDEBAR_WIDTH_KEY = "dream-telco-sidebar-width";
const DEFAULT_WIDTH = 252;

function WhitenoiseGroup({ item, location, navigate }: { item: { icon: React.ElementType; label: string; children: Array<{ label: string; path: string }> }; location: string; navigate: (path: string) => void }) {
  const [open, setOpen] = useState(() => item.children.some(child => child.path === location));
  const isChildActive = item.children.some(child => child.path === location);
  return <SidebarMenuItem>
    <SidebarMenuButton
      isActive={isChildActive}
      onClick={() => setOpen(!open)}
      tooltip={item.label}
      className="h-10 gap-3 rounded-xl font-medium text-slate-500 dark:text-slate-400 data-[active=true]:bg-emerald-50 data-[active=true]:text-emerald-700 dark:data-[active=true]:bg-emerald-950/60 dark:data-[active=true]:text-emerald-300"
    >
      <item.icon className="h-4 w-4" />
      <span className="flex-1 text-left">{item.label}</span>
      <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
    </SidebarMenuButton>
    {open && <div className="ml-4 mt-1 space-y-1 border-l border-slate-200 pl-2 dark:border-slate-700">
      {item.children.map(child => (
        <SidebarMenuButton
          key={child.path}
          isActive={location === child.path}
          onClick={() => navigate(child.path)}
          tooltip={child.label}
          className="h-9 gap-3 rounded-lg text-sm font-medium text-slate-500 dark:text-slate-400 data-[active=true]:bg-emerald-50 data-[active=true]:text-emerald-700 dark:data-[active=true]:bg-emerald-950/60 dark:data-[active=true]:text-emerald-300"
        >
          <span>{child.label}</span>
        </SidebarMenuButton>
      ))}
    </div>}
  </SidebarMenuItem>;
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    return saved ? parseInt(saved, 10) : DEFAULT_WIDTH;
  });
  const { loading, user, logout } = useAuth();
  const [authRoute, setAuthRoute] = useLocation();
  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, sidebarWidth.toString());
  }, [sidebarWidth]);
  useEffect(() => {
    const path = authRoute.split("?")[0];
    const testerPaths = ["/daily", "/history", "/profile"];
    if (user?.accountRole === "tester" && !testerPaths.includes(path))
      setAuthRoute("/daily");
  }, [authRoute, setAuthRoute, user?.accountRole]);
  if (loading) return <DashboardLayoutSkeleton />;
  if (
    !user &&
    ["/login", "/register", "/verify"].includes(authRoute.split("?")[0])
  )
    return <>{children}</>;
  if (!user)
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950">
        <div className="relative mx-4 w-full max-w-md overflow-hidden rounded-3xl bg-white p-9 shadow-2xl">
          <div className="absolute -right-16 -top-16 h-40 w-40 rounded-full bg-emerald-100" />
          <div className="relative">
            <picture>
              <source
                media="(prefers-color-scheme: dark)"
                srcSet={DREAM_TELCO_LOGO}
              />
              <img
                src={DREAM_TELCO_LOGO}
                alt="FM Legends Empire"
                className="mb-8 h-20 w-20 rounded-2xl object-contain shadow-sm"
              />
            </picture>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.24em] text-orange-600">
              FM Legends Empire
            </p>
            <h1 className="font-display text-3xl font-semibold tracking-tight text-slate-950">
              Reporting assistant
            </h1>
            <p className="mt-4 text-sm leading-6 text-slate-500">
              A structured workspace for performance, roster management, target
              tracking, and tester payouts.
            </p>
            <a
              href="/login"
              className="mt-3 flex h-11 w-full items-center justify-center rounded-md border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Sign in with email or phone
            </a>
            <div className="mt-5 text-center text-sm text-slate-500">
              Don&apos;t have an account?{" "}
              <a
                href="/register"
                className="font-semibold text-emerald-700 hover:text-emerald-800"
              >
                Register here
              </a>
            </div>
            <p className="mt-4 text-center text-[11px] text-slate-400">
              Secure access · Historical records protected
            </p>
          </div>
        </div>
      </div>
    );
  if (
    user.accountStatus !== "active" ||
    !user.isVerified ||
    !user.emailVerified ||
    !user.phoneVerified
  )
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
        <div className="w-full max-w-md rounded-3xl bg-white p-9 shadow-2xl">
          <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
            <Users className="h-6 w-6" />
          </div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.24em] text-amber-600">
            Dual verification required
          </p>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-slate-950">
            Verify email and phone
          </h1>
          <p className="mt-4 text-sm leading-6 text-slate-500">
            Access is granted only after both registered contact channels are
            verified and the account is active.
          </p>
          <div className="mt-6 space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-900">
            <p>Email: {user.emailVerified ? "Verified" : "Pending"}</p>
            <p>Phone: {user.phoneVerified ? "Verified" : "Pending"}</p>
            <p className="pt-1 text-amber-800">
              OTP delivery is not configured in this workspace yet. Connect
              approved email and SMS providers before inviting new users.
            </p>
          </div>
          <Button
            onClick={() => logout()}
            variant="outline"
            className="mt-7 h-11 w-full"
          >
            Sign out
          </Button>
        </div>
      </div>
    );
  return (
    <SidebarProvider
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <DashboardLayoutContent setSidebarWidth={setSidebarWidth}>
        {children}
      </DashboardLayoutContent>
    </SidebarProvider>
  );
}

function DashboardLayoutContent({
  children,
  setSidebarWidth,
}: {
  children: React.ReactNode;
  setSidebarWidth: (width: number) => void;
}) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [location, setLocation] = useLocation();
  const { state, toggleSidebar } = useSidebar();
  const isCollapsed = state === "collapsed";
  const [isResizing, setIsResizing] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      if (!isResizing || isCollapsed) return;
      const left = sidebarRef.current?.getBoundingClientRect().left ?? 0;
      const next = Math.min(360, Math.max(220, event.clientX - left));
      setSidebarWidth(next);
    };
    const handleMouseUp = () => setIsResizing(false);
    if (isResizing) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "col-resize";
    }
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
    };
  }, [isResizing, isCollapsed, setSidebarWidth]);
  const role = user?.accountRole;
  const isSuper = role === "super_admin";
  const isHq = role === "hq_admin" || isSuper;
  const isManager = role === "manager" || isHq;
  const visibleMenuItems = menuItems.filter(
    item =>
      (!item.superOnly || isSuper) &&
      (!item.hqOnly || isHq) &&
      (!item.staffOnly || isManager) &&
      (!item.leaderOnly || role === "team_leader" || isManager || user?.role === "admin") &&
      (role !== "tester" ||
        item.testerOnly ||
        item.path === "/daily")
  );
  const active =
    visibleMenuItems.find(item => item.path === location) ??
    visibleMenuItems[0];
  const navigate = (path: string) => {
    setLocation(path);
    if (isMobile) toggleSidebar();
  };
  return (
    <>
      <div ref={sidebarRef} className="relative shrink-0">
        <Sidebar
          collapsible="icon"
          className="border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950"
          disableTransition={isResizing}
        >
          <SidebarHeader className="h-[94px] justify-center border-b border-slate-100 dark:border-slate-800">
            <div className="flex w-full items-center gap-3 px-3">
              <button
                onClick={toggleSidebar}
                className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-slate-200 bg-white p-1 shadow-sm focus-visible:ring-2 focus-visible:ring-orange-500 dark:border-slate-700 dark:bg-slate-950"
                aria-label="Toggle navigation"
              >
                <img
                  src={
                    theme === "dark"
                      ? DREAM_TELCO_LOGO
                      : DREAM_TELCO_LOGO
                  }
                  onError={event => {
                    event.currentTarget.src =
                      DREAM_TELCO_LOGO;
                  }}
                  alt="FM Legends Empire logo"
                  className="h-full w-full object-contain"
                />
              </button>
              {!isCollapsed && (
                <div className="min-w-0">
                  <p className="truncate font-display text-sm font-semibold text-slate-950 dark:text-slate-100">
                    FM Legends Empire
                  </p>
                  <p className="truncate text-[10px] font-medium uppercase tracking-[0.16em] text-orange-600">
                    Reporting OS
                  </p>
                  <p className="mt-1 truncate text-[10px] text-slate-400">
                    Operations workspace
                  </p>
                </div>
              )}
            </div>
          </SidebarHeader>
          <SidebarContent className="gap-0 py-4">
            <div className="px-4 pb-2 text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 group-data-[collapsible=icon]:hidden">
              Workspace
            </div>
            <SidebarMenu className="px-2">
              {visibleMenuItems.map(item => (
                item.children
                  ? <WhitenoiseGroup key={item.label} item={item as { icon: React.ElementType; label: string; children: Array<{ label: string; path: string }> }} location={location} navigate={navigate} />
                  : <SidebarMenuItem key={item.label}>
                  <SidebarMenuButton
                    isActive={location === item.path}
                    onClick={() => navigate(item.path ?? "/")}
                    tooltip={item.label}
                    className="h-10 gap-3 rounded-xl font-medium text-slate-500 dark:text-slate-400 data-[active=true]:bg-emerald-50 data-[active=true]:text-emerald-700 dark:data-[active=true]:bg-emerald-950/60 dark:data-[active=true]:text-emerald-300"
                  >
                    <item.icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
            <div className="mx-4 mt-6 rounded-2xl bg-slate-950 p-4 text-white group-data-[collapsible=icon]:hidden">
              <FileSpreadsheet className="mb-3 h-4 w-4 text-emerald-300" />
              <p className="text-xs font-semibold">Reporting discipline</p>
              <p className="mt-1 text-[11px] leading-5 text-slate-400">
                Missing data stays visible. History stays protected.
              </p>
            </div>
          </SidebarContent>
          <SidebarFooter className="border-t border-slate-100 p-3 dark:border-slate-800">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-900 group-data-[collapsible=icon]:justify-center">
                  <Avatar className="h-8 w-8 border border-slate-200 dark:border-slate-700">
                    <AvatarFallback className="bg-emerald-50 text-xs font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                      {user?.name?.charAt(0).toUpperCase() ?? "U"}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
                    <p className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                      {user?.name || "Workspace user"}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {user?.email || "Signed in"}
                    </p>
                  </div>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem
                  onClick={logout}
                  className="cursor-pointer text-rose-600"
                >
                  <LogOut className="mr-2 h-4 w-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarFooter>
        </Sidebar>
        <div
          onMouseDown={() => !isCollapsed && setIsResizing(true)}
          className={`absolute right-0 top-0 z-50 hidden h-full w-1 cursor-col-resize hover:bg-emerald-200 md:block ${isCollapsed ? "!hidden" : ""}`}
        />
      </div>
      <SidebarInset className="min-w-0 overflow-x-hidden bg-[#f7f9fc] dark:bg-slate-950">
        <header className="sticky top-0 z-30 flex min-h-[82px] flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-[#f7f9fc]/90 px-4 py-3 backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/90 sm:flex-nowrap sm:px-6 sm:py-0 lg:px-9">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex items-center gap-2 md:hidden">
              <SidebarTrigger className="h-9 w-9 shrink-0 rounded-xl bg-white dark:bg-slate-900" />
              <div className="h-9 w-9 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm dark:border-slate-700 dark:bg-slate-950">
                <img
                  src={
                    theme === "dark"
                      ? DREAM_TELCO_LOGO
                      : DREAM_TELCO_LOGO
                  }
                  onError={event => {
                    event.currentTarget.src =
                      DREAM_TELCO_LOGO;
                  }}
                  alt="FM Legends Empire logo"
                  className="h-full w-full object-contain"
                />
              </div>
            </div>
            <div className="min-w-0">
              <p className="truncate text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">
                Operations / {active.label}
              </p>
              <p className="mt-1 truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Daily reporting workspace
              </p>
              <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                Hey, welcome {user?.name ?? "back"}.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                theme === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
              className="flex h-9 items-center gap-2 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 shadow-sm hover:border-orange-300 hover:text-orange-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-orange-500 dark:hover:text-orange-300"
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800">
                {theme === "dark" ? (
                  <Sun className="h-3.5 w-3.5" />
                ) : (
                  <Moon className="h-3.5 w-3.5" />
                )}
              </span>
              <span className="hidden sm:inline">
                {theme === "dark" ? "Light" : "Dark"}
              </span>
            </button>
            <div className="hidden items-center gap-2 text-xs text-slate-400 sm:flex">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Data integrity checks on
            </div>
          </div>
        </header>
        <main className="min-w-0 flex-1 overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8 lg:px-9">
          {children}
        </main>
      </SidebarInset>
    </>
  );
}
