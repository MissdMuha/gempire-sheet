import {terrainDrawing} from './table-terrain.js';

self.onmessage = ({data}) => {
    self.postMessage({id:data.id, svg:terrainDrawing(data.cells)});
};
