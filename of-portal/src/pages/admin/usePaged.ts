import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../../api/http";
import type { Page } from "../../api/types";

type Fetcher<T> = (cursor: string | undefined) => Promise<Page<T>>;

export function usePaged<T>(fetcher: Fetcher<T>, cursorOf: (page: Page<T>) => string | null | undefined, key: string) {
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const cursorRef = useRef(cursorOf);
  cursorRef.current = cursorOf;

  const load = useCallback(async (cursor: string | undefined, append: boolean) => {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const page = await fetcherRef.current(cursor);
      if (current !== generation.current) return;
      setItems((existing) => (append ? [...existing, ...page.data] : page.data));
      setNext(cursorRef.current(page) ?? null);
    } catch (err) {
      if (current === generation.current) setError(describeError(err));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(undefined, false);
  }, [key, load]);

  return {
    items,
    setItems,
    loading,
    error,
    hasMore: next !== null,
    loadMore: () => (next ? load(next, true) : Promise.resolve()),
    reload: () => load(undefined, false),
  };
}
