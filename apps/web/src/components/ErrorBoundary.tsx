import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

export class ErrorBoundary extends Component<{ readonly children: ReactNode }, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = { hasError: false, message: "" };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || "Unexpected rendering error." };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("NEXVISION UI ErrorBoundary caught error:", error, info.componentStack);
  }

  public override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-full flex-col items-center justify-center p-8 text-center">
          <AlertTriangle className="mb-3 h-8 w-8 text-destructive" />
          <h2 className="text-base font-semibold text-foreground">Something went wrong in this view</h2>
          <p className="mt-1 max-w-md text-xs text-muted">{this.state.message}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => this.setState({ hasError: false, message: "" })}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function RouteLoadingFallback({ label = "Loading workspace..." }: { readonly label?: string }) {
  return (
    <div className="flex h-full min-h-[200px] items-center justify-center text-muted">
      <Loader2 className="mr-2 h-4 w-4 animate-spin text-accent" />
      <span className="text-xs">{label}</span>
    </div>
  );
}
