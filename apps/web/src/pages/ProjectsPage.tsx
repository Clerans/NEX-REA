import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { FolderKanban, Plus, FileText, MessagesSquare, Boxes, ArrowRight } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { ProjectItem } from "@/lib/types";
import { Badge, Card } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Input";

const createProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required.").max(140),
  description: z.string().trim().max(2000).optional(),
  instructions: z.string().max(64_000).optional(),
});

type CreateProjectValues = z.infer<typeof createProjectSchema>;

export function ProjectsPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const projectsQuery = useQuery({
    queryKey: ["projects", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () => apiFetch<{ projects: ProjectItem[] }>(`/api/v1/workspaces/${activeWorkspaceId}/projects`),
  });

  const form = useForm<CreateProjectValues>({
    resolver: zodResolver(createProjectSchema),
    defaultValues: { name: "", description: "", instructions: "" },
  });

  const createMutation = useMutation({
    mutationFn: (values: CreateProjectValues) =>
      apiFetch<{ project: ProjectItem }>(`/api/v1/workspaces/${activeWorkspaceId}/projects`, {
        method: "POST",
        body: values,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["projects", activeWorkspaceId] });
      toast({ title: `Created project "${res.project.name}"`, variant: "success" });
      setOpen(false);
      form.reset();
      navigate(`/projects/${res.project.id}`);
    },
    onError: (err) => {
      toast({
        title: "Unable to create project",
        description: err instanceof ApiError ? err.message : "Validation error",
        variant: "error",
      });
    },
  });

  const projects = projectsQuery.data?.projects ?? [];

  return (
    <div className="h-full overflow-y-auto px-4 py-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
              Projects &amp; Knowledge Spaces
            </h1>
            <p className="mt-1 text-sm text-muted">
              Organize custom instructions, grounded knowledge documents, conversations, and access controls.
            </p>
          </div>

          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button>
                <Plus className="h-4 w-4" />
                New Project
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create a project</DialogTitle>
                <DialogDescription>
                  Projects bundle system instructions, uploaded documents, and workspace RBAC permissions.
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={form.handleSubmit((v) => createMutation.mutate(v))}
                className="space-y-4"
              >
                <div className="space-y-1.5">
                  <label htmlFor="proj-name" className="text-xs font-medium">
                    Project Name
                  </label>
                  <Input id="proj-name" placeholder="Security Audit Copilot" {...form.register("name")} />
                  {form.formState.errors.name && (
                    <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="proj-desc" className="text-xs font-medium">
                    Description
                  </label>
                  <Input
                    id="proj-desc"
                    placeholder="Architecture specs and threat-model notes"
                    {...form.register("description")}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="proj-inst" className="text-xs font-medium">
                    System Instructions
                  </label>
                  <Textarea
                    id="proj-inst"
                    rows={4}
                    placeholder="Always cite uploaded architecture documents and highlight security risks."
                    {...form.register("instructions")}
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending ? "Creating..." : "Create Project"}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        </div>

        {projectsQuery.isLoading ? (
          <p className="text-sm text-muted">Loading projects...</p>
        ) : projects.length === 0 ? (
          <Card className="flex flex-col items-center justify-center py-12 text-center">
            <FolderKanban className="mb-3 h-8 w-8 text-accent" />
            <h2 className="text-base font-semibold text-foreground">No projects yet</h2>
            <p className="mt-1 max-w-md text-xs text-muted">
              Create your first project to share custom model instructions and searchable knowledge documents.
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {projects.map((p) => (
              <Link key={p.id} to={`/projects/${p.id}`} className="group">
                <Card className="h-full transition-colors group-hover:border-accent/60">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-foreground">{p.name}</h2>
                      {p.description && (
                        <p className="mt-1 line-clamp-2 text-xs text-muted">{p.description}</p>
                      )}
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-muted group-hover:text-accent" />
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                    <Badge>
                      <FileText className="h-3 w-3" /> {p._count?.documents ?? 0} docs
                    </Badge>
                    <Badge>
                      <MessagesSquare className="h-3 w-3" /> {p._count?.conversations ?? 0} threads
                    </Badge>
                    <Badge>
                      <Boxes className="h-3 w-3" /> {p._count?.artifacts ?? 0} artifacts
                    </Badge>
                    {p.preferredProvider && p.preferredModel && (
                      <Badge variant="accent">
                        {p.preferredProvider}:{p.preferredModel}
                      </Badge>
                    )}
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
