"use client";

// 达人库的三个表单弹窗：登记达人、登记建联记录（邀约 / 回复 / 跟进 / 拒绝 / 备注）、修改资料，
// 以及页头的“登记达人”按钮。
// 系统只记录员工实际做过的事，不替员工给达人发消息；规则都在 core，
// 这里只收集输入，把服务端打回来的原因原样显示给员工。

import type { CreatorDetailView, CreatorView } from "@geo-platform/core";
import {
  CREATOR_EVENT_LABELS,
  CREATOR_STATUS_LABELS,
  type CreatorEventKind,
  type CreatorStatus,
  creatorEventKinds,
  creatorStatuses,
  VIRAL_PLATFORM_LABELS,
  type ViralPlatform,
  viralPlatforms,
} from "@geo-platform/shared";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { creatorHref } from "@/lib/links";
import { useRequestKey } from "@/lib/request-key";

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-[#284469]">
        {label}
      </Label>
      {children}
    </div>
  );
}

interface FormDialogProps {
  title: string;
  description?: string;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}

function FormDialog({
  title,
  description,
  submitLabel,
  pending,
  error,
  onClose,
  onSubmit,
  children,
}: FormDialogProps) {
  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      description={description}
      className="sm:max-w-[640px]"
      footerLeft={
        <Button variant="outline" onClick={onClose} disabled={pending}>
          取消
        </Button>
      }
      footer={
        <Button onClick={onSubmit} disabled={pending}>
          {pending ? "正在保存…" : submitLabel}
        </Button>
      }
    >
      {children}
      {error ? (
        <p role="alert" className="text-[#BF2930]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

/** 现在的时间，按浏览器本机的时区写成 datetime-local 要的格式。员工应该改成事情实际发生的那一刻。 */
function nowInput(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 标签按中英文逗号拆开。 */
function splitTags(text: string): string[] {
  return text
    .split(/[，,]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

interface AddCreatorDialogProps {
  onClose: () => void;
  /** 登记成功后拿到新达人的编号：页面跳到这位达人的详情 */
  onAdded: (creatorId: string) => void;
}

/** 手工登记一位达人。登记的人就是负责人；账号名和主页链接照实际填写。 */
export function AddCreatorDialog({ onClose, onAdded }: AddCreatorDialogProps) {
  const requestKey = useRequestKey();
  const [platform, setPlatform] = useState<ViralPlatform>("instagram");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [profileUrl, setProfileUrl] = useState("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const trimmed = username.trim();
    if (!trimmed) {
      setError("请填写达人的账号名");
      return;
    }
    const body = {
      platform,
      username: trimmed,
      displayName: displayName.trim(),
      ...(profileUrl.trim() ? { profileUrl: profileUrl.trim() } : {}),
      note: note.trim(),
    };
    setPending(true);
    setError(null);
    try {
      const created = await api<Jsonified<CreatorView>>("/api/v1/creators", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(body), ...body }),
      });
      toast.success("达人已登记，由你负责建联");
      onAdded(created.id);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="登记达人"
      description="爆款作者会自动进达人库，这里登记的是采集工具里还没有的达人。登记后由你负责建联。"
      submitLabel="登记"
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="平台" htmlFor="creator-platform">
          <Select
            id="creator-platform"
            value={platform}
            onChange={(event) => setPlatform(event.target.value as ViralPlatform)}
          >
            {viralPlatforms.map((value) => (
              <option key={value} value={value}>
                {VIRAL_PLATFORM_LABELS[value]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="账号名" htmlFor="creator-username">
          <Input
            id="creator-username"
            value={username}
            maxLength={100}
            placeholder="例如 thegracecoat"
            onChange={(event) => setUsername(event.target.value)}
          />
        </Field>
      </div>
      <Field label="昵称（可选）" htmlFor="creator-display-name">
        <Input
          id="creator-display-name"
          value={displayName}
          maxLength={100}
          onChange={(event) => setDisplayName(event.target.value)}
        />
      </Field>
      <Field label="主页链接（可选）" htmlFor="creator-profile-url">
        <Input
          id="creator-profile-url"
          type="url"
          value={profileUrl}
          maxLength={500}
          placeholder="https://www.instagram.com/thegracecoat/"
          onChange={(event) => setProfileUrl(event.target.value)}
        />
      </Field>
      <Field label="备注（可选）" htmlFor="creator-note">
        <Textarea
          id="creator-note"
          rows={2}
          value={note}
          maxLength={1000}
          placeholder="领域、风格，或者是在哪里发现的"
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

interface CreatorEventDialogProps {
  creator: Jsonified<CreatorDetailView>;
  /** 从哪个按钮进来的，就是这一种记录；员工可以在这里改 */
  kind: CreatorEventKind;
  onClose: () => void;
  onSaved: () => void;
}

/** 一条建联记录：做了什么、什么时候发生的、这次之后下次哪天跟进。 */
export function CreatorEventDialog({
  creator,
  kind: initialKind,
  onClose,
  onSaved,
}: CreatorEventDialogProps) {
  const requestKey = useRequestKey();
  const [kind, setKind] = useState<CreatorEventKind>(initialKind);
  const [text, setText] = useState("");
  const [happenedAt, setHappenedAt] = useState(nowInput);
  const [nextFollowUpDate, setNextFollowUpDate] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const trimmed = text.trim();
    if (!trimmed) {
      setError("请写明做了什么，或对方怎么回的");
      return;
    }
    const body = {
      kind,
      text: trimmed,
      // 输入框里是本机时间，换成标准时间交给服务端
      ...(happenedAt ? { happenedAt: new Date(happenedAt).toISOString() } : {}),
      ...(kind !== "declined" && nextFollowUpDate ? { nextFollowUpDate } : {}),
    };
    setPending(true);
    setError(null);
    try {
      await api(`/api/v1/creators/${creator.id}/events`, {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(body), ...body }),
      });
      toast.success(`${CREATOR_EVENT_LABELS[kind]}已登记`);
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title={CREATOR_EVENT_LABELS[kind]}
      description={`@${creator.username} · 现在的状态：${CREATOR_STATUS_LABELS[creator.status]}`}
      submitLabel="保存记录"
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label="记录类型" htmlFor="creator-event-kind">
        <Select
          id="creator-event-kind"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as CreatorEventKind);
            setError(null);
          }}
        >
          {creatorEventKinds.map((value) => (
            <option key={value} value={value}>
              {CREATOR_EVENT_LABELS[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="做了什么，或对方怎么回的" htmlFor="creator-event-text">
        <Textarea
          id="creator-event-text"
          rows={3}
          value={text}
          maxLength={1000}
          placeholder={kind === "note" ? "备注" : "例如：在主页的邮箱发了合作邀约，介绍了我们的产品"}
          onChange={(event) => setText(event.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="发生时间（本机时间）" htmlFor="creator-event-at">
          <Input
            id="creator-event-at"
            type="datetime-local"
            value={happenedAt}
            onChange={(event) => setHappenedAt(event.target.value)}
          />
        </Field>
        {kind !== "declined" ? (
          <Field label="下次跟进日期（可选）" htmlFor="creator-event-next">
            <Input
              id="creator-event-next"
              type="date"
              value={nextFollowUpDate}
              onChange={(event) => setNextFollowUpDate(event.target.value)}
            />
          </Field>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        这里只是记录，系统不会替你给达人发消息。登记邀约或跟进后，原先排好的下次跟进视为已办，要跟进请填一个新的日期。
      </p>
    </FormDialog>
  );
}

interface CreatorEditDialogProps {
  creator: Jsonified<CreatorDetailView>;
  onClose: () => void;
  onSaved: () => void;
}

/** 修改达人的资料。只提交改过的项；标成“已拒绝”时不再安排跟进。 */
export function CreatorEditDialog({ creator, onClose, onSaved }: CreatorEditDialogProps) {
  const [displayName, setDisplayName] = useState(creator.displayName);
  const [followers, setFollowers] = useState(creator.followers === null ? "" : String(creator.followers));
  const [bio, setBio] = useState(creator.bio);
  const [tags, setTags] = useState(creator.tags.join(", "));
  const [contact, setContact] = useState(creator.contact ?? "");
  const [status, setStatus] = useState<CreatorStatus>(creator.status);
  const [nextFollowUpDate, setNextFollowUpDate] = useState(creator.nextFollowUpDate ?? "");
  const [note, setNote] = useState(creator.note);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const changes: Record<string, unknown> = {};
    if (displayName.trim() !== creator.displayName) changes.displayName = displayName.trim();
    const followersValue = followers.trim() === "" ? null : Number(followers);
    if (followersValue !== creator.followers) changes.followers = followersValue;
    if (bio.trim() !== creator.bio) changes.bio = bio.trim();
    const tagsValue = splitTags(tags);
    if (tagsValue.join("\n") !== creator.tags.join("\n")) changes.tags = tagsValue;
    if (contact.trim() !== (creator.contact ?? "")) changes.contact = contact.trim();
    if (status !== creator.status) changes.status = status;
    // 清空日期表示不再安排跟进
    if ((nextFollowUpDate || null) !== creator.nextFollowUpDate)
      changes.nextFollowUpDate = nextFollowUpDate || null;
    if (note.trim() !== creator.note) changes.note = note.trim();
    if (Object.keys(changes).length === 0) {
      toast.success("资料没有要修改的内容");
      onClose();
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api(`/api/v1/creators/${creator.id}`, { method: "PATCH", body: JSON.stringify(changes) });
      toast.success("达人资料已保存");
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="修改达人资料"
      description={`@${creator.username}`}
      submitLabel="保存"
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="昵称" htmlFor="creator-edit-display-name">
          <Input
            id="creator-edit-display-name"
            value={displayName}
            maxLength={100}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </Field>
        <Field label="粉丝数（不知道就留空）" htmlFor="creator-edit-followers">
          <Input
            id="creator-edit-followers"
            type="number"
            min={0}
            value={followers}
            onChange={(event) => setFollowers(event.target.value)}
          />
        </Field>
      </div>
      <Field label="简介" htmlFor="creator-edit-bio">
        <Textarea
          id="creator-edit-bio"
          rows={2}
          value={bio}
          maxLength={500}
          placeholder="领域、内容风格"
          onChange={(event) => setBio(event.target.value)}
        />
      </Field>
      <Field label="标签（用逗号分开，最多 10 个）" htmlFor="creator-edit-tags">
        <Input
          id="creator-edit-tags"
          value={tags}
          maxLength={240}
          placeholder="穿搭, 慢生活"
          onChange={(event) => setTags(event.target.value)}
        />
      </Field>
      <Field label="联系方式（只能填员工实际拿到的）" htmlFor="creator-edit-contact">
        <Input
          id="creator-edit-contact"
          value={contact}
          maxLength={200}
          onChange={(event) => setContact(event.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="建联状态" htmlFor="creator-edit-status">
          <Select
            id="creator-edit-status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as CreatorStatus);
              setError(null);
            }}
          >
            {creatorStatuses.map((value) => (
              <option key={value} value={value}>
                {CREATOR_STATUS_LABELS[value]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="下次跟进日期（清空表示不再安排）" htmlFor="creator-edit-next">
          <Input
            id="creator-edit-next"
            type="date"
            value={nextFollowUpDate}
            disabled={status === "declined"}
            onChange={(event) => setNextFollowUpDate(event.target.value)}
          />
        </Field>
      </div>
      <Field label="备注" htmlFor="creator-edit-note">
        <Textarea
          id="creator-edit-note"
          rows={2}
          value={note}
          maxLength={1000}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      <p className="text-sm text-muted-foreground">
        联系方式和建联经过只有负责人和管理员看得到。对方拒绝后不再安排跟进；如果是标错了，把状态改回来。
      </p>
    </FormDialog>
  );
}

/** 页头的“登记达人”按钮和它的弹窗。登记成功后跳到这位达人的详情。 */
export function CreatorAddButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>登记达人</Button>
      {open ? (
        <AddCreatorDialog
          onClose={() => setOpen(false)}
          onAdded={(creatorId) => {
            setOpen(false);
            // 跳到详情地址时服务端本来就会重新读一遍；紧接着再刷新会和这次跳转抢着提交。
            router.push(creatorHref(creatorId));
          }}
        />
      ) : null}
    </>
  );
}
