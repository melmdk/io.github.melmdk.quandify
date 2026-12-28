'use strict';

import { QuandifyDevice } from '../../lib/device';

module.exports = class extends QuandifyDevice {

  kind = 'detector' as const;

};
