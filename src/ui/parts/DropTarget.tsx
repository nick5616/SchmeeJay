import { useState, type ReactNode } from 'react';
import type { DeckId } from '../../controls/registry';
import { filesFromDrop } from '../../library/files';
import { isAudioFileName } from '../../library/types';
import { loadFile } from '../../controls/deck-actions';
import { importFiles } from '../../library/library';
import { toast } from '../../state/shmeejay-state';

/** Drop audio on a deck to load and play it; extra files go to the library. */
export function DropTarget({ deck, children, className }: { deck: DeckId; children: ReactNode; className?: string }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`drop-target ${over ? 'over' : ''} ${className ?? ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const files = (await filesFromDrop(e.dataTransfer)).filter((f) => isAudioFileName(f.name));
        if (!files.length) {
          toast('No audio files in that drop.');
          return;
        }
        await loadFile(deck, files[0]);
        if (files.length > 1) void importFiles(files.slice(1));
      }}
    >
      {children}
    </div>
  );
}
