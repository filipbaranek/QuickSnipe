// Zara's pages need nothing beyond the generic driver so far. Zara-only behaviour belongs here,
// as overrides of single steps, not in the shared driver.

import type { DriverContext } from '../../core/adapter';
import { SelectorDriver } from '../selector/driver';
import { zaraSelectors, zaraSizeState } from './selectors';
import { effectiveTexts, type ZaraSettings } from './settings';
import { classifyZaraUrl, parseZaraProductRef } from './urls';

export class ZaraPageDriver extends SelectorDriver {
  constructor(doc: Document, settings: ZaraSettings, ctx: DriverContext) {
    super(
      doc,
      {
        shopName: 'Zara',
        selectors: zaraSelectors,
        sizeState: zaraSizeState,
        texts: effectiveTexts(settings),
        classifyUrl: classifyZaraUrl,
        parseProductRef: parseZaraProductRef,
      },
      ctx,
    );
  }
}
