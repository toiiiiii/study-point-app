"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "../src/lib/firebase";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  getDoc,
  setDoc,
  increment,
  runTransaction,
} from "firebase/firestore";

type Role = "kid" | "parent" | "admin";

type Todo = {
  id: string;
  title: string;
  points: number;

  // 二段階チェック
  doneByKid: boolean;
  approvedByParent: boolean;

  createdAt?: any;

  // 写真（FirestoreにdataURLで保存）
  photoDataUrl?: string;

  // ★残高計算のため：承認で既に残高へ反映済みかどうか
  balanceApplied?: boolean;
};

type DailyMission = {
  id: string;
  title: string;
  points: number;
  doneByKid: boolean;
  approvedByParent: boolean;
  photoDataUrl?: string;
  createdAt?: any;
};

type ShopItem = {
  id: string;
  name: string;
  cost: number;
  note?: string;
};

// パスコード（Authなしの簡易版）
const ADMIN_PASSCODE = "1234";
const PARENT_PASSCODE = "2222";
const KID_PASSCODE = "";

// ★残高ドキュメント（1つだけ）
const BALANCE_DOC_PATH = { col: "meta", doc: "balances" };

async function fileToCompressedDataUrl(
  file: File,
  opts?: { maxW?: number; maxH?: number; quality?: number }
) {
  const maxW = opts?.maxW ?? 900;
  const maxH = opts?.maxH ?? 900;
  const quality = opts?.quality ?? 0.72;

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("画像のデコードに失敗しました"));
    i.src = dataUrl;
  });

  const scale = Math.min(maxW / img.width, maxH / img.height, 1);
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvasが使えません");

  ctx.drawImage(img, 0, 0, w, h);

  return canvas.toDataURL("image/jpeg", quality);
}

// ★残高docがなければ作る（初期化）
async function ensureBalanceDoc() {
  const ref = doc(db, BALANCE_DOC_PATH.col, BALANCE_DOC_PATH.doc);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, { realBalance: 0, updatedAt: serverTimestamp() });
  }
}

export default function Home() {
  //UI状態
  const [tab, setTab] = useState<"todo" | "daily" | "shop">("todo");
  const [role, setRole] = useState<Role>("kid");
  const [pass, setPass] = useState("");
  const [isAuthed, setIsAuthed] = useState(false);

  const [msg, setMsg] = useState("");

  // ★残高（表示用）
  const [realBalance, setRealBalance] = useState<number>(0);

  //Todo
  const [todos, setTodos] = useState<Todo[]>([]);
  const [title, setTitle] = useState("");
  const [points, setPoints] = useState<number>(10);
  const [newImage, setNewImage] = useState<File | null>(null);

  // 既存Todoへ写真添付（弟/親が送る）
  const hiddenFileRef = useRef<HTMLInputElement | null>(null);
  const [attachTargetId, setAttachTargetId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  //Daily
  const [daily, setDaily] = useState<DailyMission[]>([]);

  //Shop
  const [shopItems] = useState<ShopItem[]>([
    { id: "s1", name: "お菓子1つ", cost: 30, note: "コンビニでOK" },
    { id: "s2", name: "ゲーム時間 +30分", cost: 80 },
    { id: "s3", name: "好きなジュース", cost: 50 },
    { id: "s4", name: "週末の外食リクエスト", cost: 200 },
  ]);

  //Firestore購読
  useEffect(() => {
    // ★残高docを初期化して購読
    (async () => {
      await ensureBalanceDoc();
      const balRef = doc(db, BALANCE_DOC_PATH.col, BALANCE_DOC_PATH.doc);
      return onSnapshot(balRef, (snap) => {
        const data = snap.data() as any;
        setRealBalance(Number(data?.realBalance ?? 0));
      });
    })();
  }, []);

  useEffect(() => {
    const q = query(collection(db, "todos"), orderBy("createdAt", "desc"));
    const unsub = onSnapshot(q, (snap) => {
      const list: Todo[] = snap.docs.map((d) => {
        const data = d.data() as any;
        return {
          id: d.id,
          title: data.title ?? "",
          points: Number(data.points ?? 0),
          doneByKid: Boolean(data.doneByKid ?? false),
          approvedByParent: Boolean(data.approvedByParent ?? false),
          photoDataUrl: data.photoDataUrl ?? undefined,
          createdAt: data.createdAt,
          balanceApplied: Boolean(data.balanceApplied ?? false),
        };
      });
      setTodos(list);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    // Dailyミッションは別コレクション（なければ空でOK）
    const q = query(
      collection(db, "dailyMissions"),
      orderBy("createdAt", "desc")
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: DailyMission[] = snap.docs.map((d) => {
          const data = d.data() as any;
          return {
            id: d.id,
            title: data.title ?? "",
            points: Number(data.points ?? 0),
            doneByKid: Boolean(data.doneByKid ?? false),
            approvedByParent: Boolean(data.approvedByParent ?? false),
            photoDataUrl: data.photoDataUrl ?? undefined,
            createdAt: data.createdAt,
          };
        });
        setDaily(list);
      },
      () => {
        setDaily([]);
      }
    );
    return () => unsub();
  }, []);

  //権限
  const canAdmin = role === "admin" && isAuthed;
  const canParent = role === "parent" && isAuthed;
  const canKid = role === "kid" && isAuthed;

  function login() {
    setMsg("");
    if (role === "admin") {
      setIsAuthed(pass === ADMIN_PASSCODE);
      if (pass !== ADMIN_PASSCODE) setMsg("管理者パスが違います");
      return;
    }
    if (role === "parent") {
      setIsAuthed(pass === PARENT_PASSCODE);
      if (pass !== PARENT_PASSCODE) setMsg("親パスが違います");
      return;
    }
    // kid
    if (KID_PASSCODE === "") {
      setIsAuthed(true);
      return;
    }
    setIsAuthed(pass === KID_PASSCODE);
    if (pass !== KID_PASSCODE) setMsg("弟パスが違います");
  }

  function logout() {
    setIsAuthed(false);
    setPass("");
    setMsg("");
  }

  //ポイント計算（参考表示用：仮と本）
  const pointsKidTemp = useMemo(() => {
    return todos
      .filter((t) => t.doneByKid)
      .reduce((sum, t) => sum + (Number.isFinite(t.points) ? t.points : 0), 0);
  }, [todos]);

  const pointsApprovedSum = useMemo(() => {
    // 承認済みの合計（参考：残高とは別物）
    return todos
      .filter((t) => t.approvedByParent)
      .reduce((sum, t) => sum + (Number.isFinite(t.points) ? t.points : 0), 0);
  }, [todos]);

  const stats = useMemo(() => {
    const total = todos.length;
    const kidDone = todos.filter((t) => t.doneByKid).length;
    const approved = todos.filter((t) => t.approvedByParent).length;
    const progressKid = total === 0 ? 0 : Math.round((kidDone / total) * 100);
    const progressApproved =
      total === 0 ? 0 : Math.round((approved / total) * 100);
    return { total, kidDone, approved, progressKid, progressApproved };
  }, [todos]);

  //今日ラベル
  const todayLabel = useMemo(() => {
    return new Date().toLocaleDateString("ja-JP", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    });
  }, []);

  //Todo操作
  const canAddTodo = canAdmin && todos.length < 5;

  async function addTodo() {
    setMsg("");
    if (!canAddTodo) return;
    const t = title.trim();
    if (!t) return;

    const payload: any = {
      title: t,
      points: Number(points) || 0,
      doneByKid: false,
      approvedByParent: false,
      balanceApplied: false,
      createdAt: serverTimestamp(),
    };

    if (newImage) {
      try {
        payload.photoDataUrl = await fileToCompressedDataUrl(newImage, {
          maxW: 900,
          maxH: 900,
          quality: 0.72,
        });
      } catch (e: any) {
        setMsg(e?.message ?? "画像処理に失敗しました");
        return;
      }
    }

    await addDoc(collection(db, "todos"), payload);
    setTitle("");
    setPoints(10);
    setNewImage(null);
  }

  async function toggleKid(todo: Todo) {
    if (!canKid && !canAdmin) return;
    setMsg("");

    const newKid = !todo.doneByKid;

    // 弟チェックOFFに戻す時は、親承認もOFFに戻す（整合性）
    // ★承認が外れる場合、残高へ反映済みなら取り消し（-points）
    if (!newKid && todo.approvedByParent) {
      // 親承認が外れる = 本ポイント取り消し
      await applyBalanceDeltaForTodo(todo.id, -Math.abs(todo.points));
      await updateDoc(doc(db, "todos", todo.id), {
        doneByKid: false,
        approvedByParent: false,
        balanceApplied: false,
      });
      return;
    }

    await updateDoc(doc(db, "todos", todo.id), {
      doneByKid: newKid,
      approvedByParent: newKid ? todo.approvedByParent : false,
      balanceApplied: newKid ? todo.balanceApplied : false,
    });
  }

  // ★残高の増減を「二重適用」しないためにトランザクションで管理
  async function applyBalanceDeltaForTodo(todoId: string, delta: number) {
    const balRef = doc(db, BALANCE_DOC_PATH.col, BALANCE_DOC_PATH.doc);
    const todoRef = doc(db, "todos", todoId);

    await runTransaction(db, async (tx) => {
      const [balSnap, todoSnap] = await Promise.all([
        tx.get(balRef),
        tx.get(todoRef),
      ]);

      if (!balSnap.exists()) {
        tx.set(balRef, { realBalance: 0, updatedAt: serverTimestamp() });
      }

      if (!todoSnap.exists()) return;

      const t = todoSnap.data() as any;
      const points = Number(t.points ?? 0);
      const applied = Boolean(t.balanceApplied ?? false);
      const approved = Boolean(t.approvedByParent ?? false);

      // ここでは「承認ONで+」「承認OFFで-」のパターンだけ許可
      // deltaの符号で分岐（呼び出し側が責任を持つ）
      if (delta > 0) {
        // 既に適用済みなら何もしない
        if (applied) return;
        // 承認がtrueでないと加算しない
        if (!approved) return;
        tx.update(balRef, { realBalance: increment(points), updatedAt: serverTimestamp() });
        tx.update(todoRef, { balanceApplied: true });
        return;
      } else if (delta < 0) {
        // 適用してないなら何もしない
        if (!applied) return;
        // 承認がfalseでないと減算しない（取り消しの時だけ）
        if (approved) return;
        tx.update(balRef, { realBalance: increment(-Math.abs(points)), updatedAt: serverTimestamp() });
        tx.update(todoRef, { balanceApplied: false });
        return;
      }
    });
  }

  async function toggleParent(todo: Todo) {
    if (!canParent && !canAdmin) return;
    setMsg("");

    const newApproved = !todo.approvedByParent;

    if (newApproved && !todo.doneByKid) {
      setMsg("弟が先にチェックしてから承認できます");
      return;
    }

    // まず承認状態を更新
    await updateDoc(doc(db, "todos", todo.id), {
      approvedByParent: newApproved,
    });

    // ★承認ON → 残高へ +points（1回だけ）
    if (newApproved) {
      await applyBalanceDeltaForTodo(todo.id, +Math.abs(todo.points));
      return;
    }

    // ★承認OFF → 残高から -points（適用済みなら）
    // ※承認OFFにするときは、先に approvedByParent:false が反映されてる必要がある
    await applyBalanceDeltaForTodo(todo.id, -Math.abs(todo.points));
  }

  async function removeTodo(todo: Todo) {
    if (!canAdmin) return;
    setMsg("");

    // 削除時：承認済みで残高反映済みなら、先に取り消してから削除
    if (todo.approvedByParent && todo.balanceApplied) {
      // 承認を外してから取り消しを通す
      await updateDoc(doc(db, "todos", todo.id), { approvedByParent: false });
      await applyBalanceDeltaForTodo(todo.id, -Math.abs(todo.points));
    }

    await deleteDoc(doc(db, "todos", todo.id));
  }

  //写真添付
  function openAttachPicker(todoId: string) {
    if (!canKid && !canParent && !canAdmin) return;
    setMsg("");
    setAttachTargetId(todoId);
    hiddenFileRef.current?.click();
  }

  async function onPickAttachFile(file: File | null) {
    if (!file || !attachTargetId) return;
    setBusyId(attachTargetId);
    setMsg("");

    try {
      const photoDataUrl = await fileToCompressedDataUrl(file, {
        maxW: 900,
        maxH: 900,
        quality: 0.72,
      });

      await updateDoc(doc(db, "todos", attachTargetId), {
        photoDataUrl,
      });
    } catch (e: any) {
      setMsg(
        e?.message ??
          "写真の保存に失敗しました（大きいなら圧縮を強めます）"
      );
    } finally {
      setBusyId(null);
      setAttachTargetId(null);
      if (hiddenFileRef.current) hiddenFileRef.current.value = "";
    }
  }

  // ====== Daily（仮データ：コレクション空ならこれを表示） ======
  const dailyFallback: DailyMission[] = useMemo(
    () => [
      {
        id: "d1",
        title: "読書 10分",
        points: 10,
        doneByKid: false,
        approvedByParent: false,
      },
      {
        id: "d2",
        title: "計算ドリル 5問",
        points: 15,
        doneByKid: false,
        approvedByParent: false,
      },
    ],
    []
  );

  const dailyList = daily.length > 0 ? daily : dailyFallback;

  // ====== 交換（残高を減らす + 履歴保存） ======
  async function redeem(item: ShopItem) {
    setMsg("");
    if (!canParent && !canAdmin) {
      setMsg("交換は親（または管理者）だけできます");
      return;
    }
    if (realBalance < item.cost) {
      setMsg("残高が足りません");
      return;
    }

    const balRef = doc(db, BALANCE_DOC_PATH.col, BALANCE_DOC_PATH.doc);

    // ★残高減算と履歴をできるだけ一貫させる（トランザクション）
    await runTransaction(db, async (tx) => {
      const balSnap = await tx.get(balRef);
      const cur = Number((balSnap.data() as any)?.realBalance ?? 0);
      if (cur < item.cost) {
        throw new Error("残高が足りません");
      }
      tx.update(balRef, { realBalance: increment(-item.cost), updatedAt: serverTimestamp() });

      const redeemRef = doc(collection(db, "redeems"));
      tx.set(redeemRef, {
        itemId: item.id,
        itemName: item.name,
        cost: item.cost,
        createdAt: serverTimestamp(),
      });
    });

    setMsg(`交換しました：${item.name}`);
  }

  // ====== UI ======
  const roleLabel =
    role === "kid" ? "弟" : role === "parent" ? "親" : "管理者";
  const modePill =
    role === "kid"
      ? "bg-blue-100 text-blue-700"
      : role === "parent"
      ? "bg-purple-100 text-purple-700"
      : "bg-green-100 text-green-700";

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <div className="mx-auto max-w-3xl px-6 py-10">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-4xl font-bold">Study Point App</h1>
            <p className="mt-2 text-zinc-600">
              弟チェック（仮）→ 親承認（本） の二段階ポイント
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-sm text-zinc-500">{todayLabel}</div>
            <span className={`rounded-full px-3 py-1 text-sm font-semibold ${modePill}`}>
              {roleLabel}モード
            </span>
          </div>
        </div>

        {/* Tabs */}
        <div className="mt-6 flex flex-wrap gap-2">
          <button
            className={`rounded-xl px-4 py-2 text-sm font-semibold border ${
              tab === "todo" ? "bg-black text-white" : "bg-white hover:bg-zinc-50"
            }`}
            onClick={() => setTab("todo")}
          >
            やること
          </button>
          <button
            className={`rounded-xl px-4 py-2 text-sm font-semibold border ${
              tab === "daily" ? "bg-black text-white" : "bg-white hover:bg-zinc-50"
            }`}
            onClick={() => setTab("daily")}
          >
            デイリー
          </button>
          <button
            className={`rounded-xl px-4 py-2 text-sm font-semibold border ${
              tab === "shop" ? "bg-black text-white" : "bg-white hover:bg-zinc-50"
            }`}
            onClick={() => setTab("shop")}
          >
            交換所
          </button>
        </div>

        {/* Role Login */}
        <div className="mt-4 rounded-2xl border border-zinc-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-lg font-semibold">モード切替（簡易ログイン）</div>
            {isAuthed && (
              <button
                className="rounded-xl border px-4 py-2 text-sm font-semibold hover:bg-zinc-50"
                onClick={logout}
              >
                ログアウト
              </button>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <select
              className="rounded-xl border border-zinc-200 px-4 py-3"
              value={role}
              onChange={(e) => {
                setRole(e.target.value as Role);
                setIsAuthed(false);
                setPass("");
                setMsg("");
              }}
            >
              <option value="kid">弟</option>
              <option value="parent">親</option>
              <option value="admin">管理者</option>
            </select>

            <input
              className="w-48 rounded-xl border border-zinc-200 px-4 py-3"
              placeholder="パスコード（弟は空でもOK）"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
            />

            <button
              className="rounded-xl bg-black px-4 py-3 font-semibold text-white"
              onClick={login}
            >
              {isAuthed ? "ログイン中" : "ログイン"}
            </button>

            <div className="text-sm text-zinc-600">
              状態：{" "}
              {isAuthed ? (
                <span className="font-semibold text-green-600">OK</span>
              ) : (
                <span className="font-semibold text-zinc-500">未ログイン</span>
              )}
            </div>
          </div>

          <div className="mt-2 text-sm text-zinc-500">
            弟：チェック/写真のみ ｜ 親：承認/交換 ｜ 管理者：追加/削除
          </div>

          {/* ★残高表示（常に見える） */}
          <div className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm">
            残高（本）：<span className="font-semibold">{realBalance}</span> pt
            <span className="ml-3 text-zinc-500">
              （参考：承認合計 {pointsApprovedSum} pt / 仮 {pointsKidTemp} pt）
            </span>
          </div>
        </div>

        {msg && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {msg}
          </div>
        )}

        {/* Dashboard (Todoタブのとき) */}
        {tab === "todo" && (
          <>
            <div className="mt-6 grid gap-4 sm:grid-cols-3">
              <div className="rounded-2xl border border-zinc-200 bg-white p-6">
                <div className="text-sm text-zinc-500">仮ポイント（弟チェック）</div>
                <div className="mt-2 text-4xl font-extrabold">{pointsKidTemp} pt</div>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-white p-6">
                <div className="text-sm text-zinc-500">残高（本ポイント）</div>
                <div className="mt-2 text-4xl font-extrabold">{realBalance} pt</div>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-white p-6">
                <div className="text-sm text-zinc-500">進捗（弟→親）</div>
                <div className="mt-2 text-sm text-zinc-700">
                  弟 {stats.kidDone}/{stats.total}（{stats.progressKid}%） / 親 {stats.approved}/{stats.total}（{stats.progressApproved}%）
                </div>
                <div className="mt-3 h-3 w-full rounded-full bg-zinc-100">
                  <div
                    className="h-3 rounded-full bg-zinc-400"
                    style={{ width: `${stats.progressKid}%` }}
                    title="弟チェック"
                  />
                </div>
                <div className="mt-2 h-3 w-full rounded-full bg-zinc-100">
                  <div
                    className="h-3 rounded-full bg-black"
                    style={{ width: `${stats.progressApproved}%` }}
                    title="親承認"
                  />
                </div>
              </div>
            </div>

            {/* Add form (管理者のみ) */}
            <div className="mt-6 rounded-2xl border border-zinc-200 bg-white p-6">
              <div className="text-lg font-semibold">今日のやること（最大5件）</div>

              <div className="mt-4 flex flex-col gap-3">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    className="flex-1 rounded-xl border border-zinc-200 px-4 py-3"
                    placeholder="やること（例：漢字10個）"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    disabled={!canAddTodo}
                  />
                  <input
                    className="w-28 rounded-xl border border-zinc-200 px-4 py-3"
                    type="number"
                    value={points}
                    onChange={(e) => setPoints(Number(e.target.value))}
                    disabled={!canAddTodo}
                  />
                  <button
                    className={`rounded-xl px-5 py-3 font-semibold text-white ${
                      canAddTodo ? "bg-black" : "bg-zinc-300"
                    }`}
                    onClick={addTodo}
                    disabled={!canAddTodo}
                  >
                    追加
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="file"
                    accept="image/*"
                    disabled={!canAddTodo}
                    onChange={(e) => setNewImage(e.target.files?.[0] ?? null)}
                  />
                  <div className="text-sm text-zinc-500">
                    ※ 画像は自動で軽くしてFirestoreに保存
                  </div>
                </div>

                {!canAdmin && (
                  <div className="text-sm text-zinc-500">
                    ※ 追加/削除は管理者のみ
                  </div>
                )}
              </div>
            </div>

            {/* List */}
            <div className="mt-6">
              <div className="text-xl font-semibold">一覧</div>

              <input
                ref={hiddenFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => onPickAttachFile(e.target.files?.[0] ?? null)}
              />

              <div className="mt-3 space-y-3">
                {todos.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-2xl border border-zinc-200 bg-white p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-4">
                        {/* 弟チェック */}
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="h-5 w-5"
                            checked={t.doneByKid}
                            onChange={() => toggleKid(t)}
                            disabled={!(canKid || canAdmin)}
                          />
                          <span className="font-semibold">弟</span>
                        </label>

                        {/* 親承認 */}
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="h-5 w-5"
                            checked={t.approvedByParent}
                            onChange={() => toggleParent(t)}
                            disabled={!(canParent || canAdmin)}
                          />
                          <span className="font-semibold">親</span>
                        </label>

                        <div>
                          <div className="text-lg font-semibold">{t.title}</div>
                          <div className="text-sm text-zinc-500">
                            +{t.points} pt（弟→仮 / 親→残高へ反映）
                            {t.balanceApplied ? " ✅反映済み" : ""}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-semibold hover:bg-zinc-50"
                          onClick={() => openAttachPicker(t.id)}
                          disabled={!(canKid || canParent || canAdmin) || busyId === t.id}
                          title="弟が写真を送る用"
                        >
                          {busyId === t.id
                            ? "送信中..."
                            : t.photoDataUrl
                            ? "写真を変更"
                            : "写真を送る"}
                        </button>

                        {canAdmin && (
                          <button
                            className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-semibold hover:bg-zinc-50"
                            onClick={() => removeTodo(t)}
                          >
                            削除
                          </button>
                        )}
                      </div>
                    </div>

                    {t.photoDataUrl && (
                      <div className="mt-4">
                        <a
                          href={t.photoDataUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="block"
                          title="クリックで拡大"
                        >
                          <img
                            src={t.photoDataUrl}
                            alt="todo photo"
                            className="max-h-72 w-full rounded-xl border border-zinc-200 object-contain"
                          />
                        </a>
                        <div className="mt-2 text-xs text-zinc-500">
                          ※ Firestore保存のため自動圧縮されています
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {todos.length === 0 && (
                  <div className="rounded-2xl border border-zinc-200 bg-white p-6 text-zinc-500">
                    まだ何もありません。
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {/* Daily tab */}
        {tab === "daily" && (
          <div className="mt-6 rounded-2xl border border-zinc-200 bg-white p-6">
            <div className="text-xl font-semibold">デイリーミッション</div>
            <div className="mt-2 text-sm text-zinc-500">
              ※ 今は “dailyMissions” コレクションが空なら仮ミッションを表示します
            </div>

            <div className="mt-4 space-y-3">
              {dailyList.map((m) => (
                <div
                  key={m.id}
                  className="rounded-2xl border border-zinc-200 bg-white p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-lg font-semibold">{m.title}</div>
                      <div className="text-sm text-zinc-500">+{m.points} pt</div>
                    </div>
                    <div className="text-sm text-zinc-600">
                      ここは次の段階で「毎日0時にリセット」を入れる
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Shop tab */}
        {tab === "shop" && (
          <div className="mt-6 rounded-2xl border border-zinc-200 bg-white p-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-xl font-semibold">交換所</div>
                <div className="mt-1 text-sm text-zinc-500">
                  残高（本ポイント）で交換できます
                </div>
              </div>
              <div className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-sm">
                残高（本）：<span className="font-semibold">{realBalance}</span> pt
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {shopItems.map((it) => (
                <div
                  key={it.id}
                  className="rounded-2xl border border-zinc-200 bg-white p-4"
                >
                  <div className="text-lg font-semibold">{it.name}</div>
                  {it.note && <div className="text-sm text-zinc-500">{it.note}</div>}
                  <div className="mt-3 flex items-center justify-between">
                    <div className="text-sm text-zinc-700">
                      コスト：<span className="font-semibold">{it.cost}</span> pt
                    </div>
                    <button
                      className="rounded-xl bg-black px-4 py-2 text-sm font-semibold text-white disabled:bg-zinc-300"
                      onClick={() => redeem(it)}
                      disabled={!(canParent || canAdmin) || realBalance < it.cost}
                      title={!(canParent || canAdmin) ? "親/管理者のみ" : ""}
                    >
                      交換
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 text-sm text-zinc-500">
              ※ 交換すると残高が減り、履歴(redeems)にも保存されます。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
