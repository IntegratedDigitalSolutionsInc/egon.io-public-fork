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
import { AutosaveService } from '../../../tools/autosave/services/autosave.service';
import { IconSetImportExportService } from '../../../tools/icon-set-config/services/icon-set-import-export.service';
import { IconDictionaryService } from '../../../tools/icon-set-config/services/icon-dictionary.service';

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
  private readonly autosaveService = inject(AutosaveService);
  private readonly iconSetImportExportService = inject(
    IconSetImportExportService,
  );
  private readonly iconDictionaryService = inject(IconDictionaryService);

  /**
   * One at a time: they share the canvas. Problems are listed by name:
   * unreadable ones can't be opened or drawn (trying again won't help);
   * failed ones could not be loaded or saved.
   *
   * Other people's diagrams pass through the canvas, so autosave is paused
   * meanwhile, and the user's own icon set (each import stores the
   * diagram's) is put back at the end.
   */
  async rebuild(
    entries: DiagramEntry[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<RebuildResult> {
    const usersIconSet =
      this.storedIconSet() ?? this.iconDictionaryService.getDefaultIconSet();
    this.autosaveService.pause();
    let rebuilt = 0;
    const unreadable: string[] = [];
    const failed: string[] = [];
    try {
      for (const [i, entry] of entries.entries()) {
        try {
          const content = await firstValueFrom(
            this.serverStorageService.loadDiagramContent(entry.id),
          );
          let html: string;
          try {
            this.importService.importEgnText(
              JSON.stringify(content),
              entry.name,
            );
            html = await this.htmlPresentationService.generateHtmlString(
              this.modelerService.getModeler(),
              { throwOnError: true },
            );
          } catch {
            unreadable.push(entry.name);
            continue;
          }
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
    } finally {
      this.titleService.reset();
      this.importService.showEmptyStory(usersIconSet);
      this.autosaveService.resume();
    }
    return { rebuilt, unreadable, failed };
  }

  /** The user's icon set, or undefined if there is none or it's unreadable. */
  private storedIconSet() {
    try {
      return this.iconSetImportExportService.getStoredIconSetConfiguration();
    } catch {
      return undefined;
    }
  }
}
