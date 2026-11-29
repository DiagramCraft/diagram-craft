import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TbChevronLeft, TbChevronRight, TbLayoutGrid, TbX } from 'react-icons/tb';
import { Button } from '@diagram-craft/app-components/Button';
import { renderMarkdownPreview } from '../preview/mdxRenderNode';
import { clampSlideIndex, splitIntoSlides } from './splitIntoSlides';
import styles from './SlideShow.module.css';

type SlideShowProps = {
  body: string;
  title: string;
  /** 1-based slide number */
  slide: number;
  onSlideChange: (slide: number) => void;
  onExit: () => void;
};

const isInteractiveTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
};

// Base layout width at which the article typography is rendered 1:1
const BASE_WIDTH = 1000;

export const SlideShow = ({ body, title, slide, onSlideChange, onExit }: SlideShowProps) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const [overview, setOverview] = useState(false);
  const [zoom, setZoom] = useState(1);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;

  const slides = useMemo(() => splitIntoSlides(body, title), [body, title]);
  const index = clampSlideIndex(slide - 1, slides.length);
  const current = slides[index]!;

  const goTo = useCallback(
    (next: number) => onSlideChange(clampSlideIndex(next, slides.length) + 1),
    [onSlideChange, slides.length]
  );

  // Fullscreen is best effort: if denied/unsupported the fixed overlay still fills the viewport.
  useEffect(() => {
    const root = rootRef.current;
    root?.requestFullscreen?.().catch(() => undefined);
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) onExitRef.current();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (document.fullscreenElement === root) document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const update = () => setZoom(Math.min(Math.max(window.innerWidth / BASE_WIDTH, 1), 2.4));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isInteractiveTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
        case ' ':
          goTo(index + 1);
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
          goTo(index - 1);
          break;
        case 'Home':
          goTo(0);
          break;
        case 'End':
          goTo(slides.length - 1);
          break;
        case 'g':
        case 'G':
        case 'o':
        case 'O':
          setOverview(o => !o);
          break;
        case 'Escape':
          if (overview) setOverview(false);
          else onExit();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goTo, index, slides.length, overview, onExit]);

  const rendered = useMemo(() => renderMarkdownPreview(current.nodes), [current]);
  const progress = slides.length > 1 ? (index / (slides.length - 1)) * 100 : 100;

  return (
    <div
      ref={rootRef}
      className={styles.root}
      role="dialog"
      aria-label="Presentation"
      aria-modal="true"
    >
      <div className={styles.progress} style={{ width: `${progress}%` }} />

      <div className={styles.stage}>
        <button
          type="button"
          className={`${styles.zone} ${styles.zonePrev}`}
          aria-label="Previous slide"
          disabled={index === 0}
          onClick={() => goTo(index - 1)}
        />
        <div className={styles.slideScroll}>
          <article key={index} className={styles.slide} style={{ zoom }} data-testid="slide">
            {current.nodes.length === 0 ? <h1>{current.title}</h1> : rendered}
          </article>
        </div>
        <button
          type="button"
          className={`${styles.zone} ${styles.zoneNext}`}
          aria-label="Next slide"
          disabled={index === slides.length - 1}
          onClick={() => goTo(index + 1)}
        />
      </div>

      <div className={styles.controls}>
        <Button
          icon={<TbChevronLeft size={14} />}
          title="Previous (←)"
          onClick={() => goTo(index - 1)}
          disabled={index === 0}
        />
        <span className={styles.indicator} data-testid="slide-indicator">
          {index + 1} / {slides.length}
        </span>
        <Button
          icon={<TbChevronRight size={14} />}
          title="Next (→)"
          onClick={() => goTo(index + 1)}
          disabled={index === slides.length - 1}
        />
        <Button
          icon={<TbLayoutGrid size={14} />}
          title="Slide overview (G)"
          onClick={() => setOverview(o => !o)}
        />
        <Button icon={<TbX size={14} />} title="Exit (Esc)" onClick={onExit} />
      </div>

      {overview && (
        <div className={styles.overview} data-testid="slide-overview">
          <ol className={styles.overviewList}>
            {slides.map((s, i) => (
              <li key={i}>
                <button
                  type="button"
                  className={i === index ? styles.overviewItemActive : styles.overviewItem}
                  onClick={() => {
                    goTo(i);
                    setOverview(false);
                  }}
                >
                  <span className={styles.overviewNumber}>{i + 1}</span>
                  {s.title || 'Untitled'}
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
};
