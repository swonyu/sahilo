// Copyright (C) 2017-2026 Smart code 203358507

import { useEffect } from 'react';
import { usePlatform } from 'stremio/common';
import useDataExport from './useDataExport';

const useAccountExport = () => {
    const { openExternal } = usePlatform();
    const [dataExport, loadDataExport] = useDataExport();

    useEffect(() => {
        if (dataExport.exportUrl) {
            openExternal(dataExport.exportUrl);
        }
    }, [dataExport.exportUrl, openExternal]);

    return { loading: dataExport.exportLoading, start: loadDataExport };
};

export default useAccountExport;
