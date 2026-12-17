import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  DiagramEntry,
  ServerStorageService,
} from '../../../tools/server-storage/services/server-storage.service';
import { ImportDomainStoryService } from '../../../tools/import/services/import-domain-story.service';
import { HtmlPresentationService } from '../../../tools/export/services/html-presentation.service';
import { ModelerService } from '../../../tools/modeler/services/modeler.service';
import { TitleService } from '../../../tools/title/services/title.service';

export interface RebuildResult {
  rebuilt: number;
  unreadable: string[];
  failed: string[];
}

/**
 * Builds presentations for saved diagrams that have none (the old server
 * never committed them). A presentation can only be made from a diagram on
 * the canvas, so each one is loaded into the editor's modeler in turn,
 * built the way Save builds it, and saved on its own.
 */
@Injectable({
  providedIn: 'root',
})
export class PresentationRebuildService {
  private readonly serverStorageService = inject(ServerStorageService);
  private readonly importService = inject(ImportDomainStoryService);
  private readonly htmlPresentationService = inject(HtmlPresentationService);
  private readonly modelerService = inject(ModelerService);
  private readonly titleService = inject(TitleService);

  /**
   * One at a time: they share the canvas. Problems are listed by name:
   * unreadable ones are not diagrams the editor can open (trying again
   * won't help); failed ones could not be loaded, built or saved.
   */
  async rebuild(
    entries: DiagramEntry[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<RebuildResult> {
    let rebuilt = 0;
    const unreadable: string[] = [];
    const failed: string[] = [];
    for (const [i, entry] of entries.entries()) {
      try {
        const content = await firstValueFrom(
          this.serverStorageService.loadDiagramContent(entry.id),
        );
        try {
          this.importService.importEgnText(JSON.stringify(content), entry.name);
        } catch {
          unreadable.push(entry.name);
          continue;
        }
        const html = await this.htmlPresentationService.generateHtmlString(
          this.modelerService.getModeler(),
        );
        await firstValueFrom(
          this.serverStorageService.savePresentation(entry.id, html),
        );
        rebuilt++;
      } catch {
        failed.push(entry.name);
      } finally {
        onProgress?.(i + 1, entries.length);
      }
    }
    this.titleService.reset();
    this.modelerService.reset();
    return { rebuilt, unreadable, failed };
  }
}
