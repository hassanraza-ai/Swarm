import { useLayoutEffect, useRef, useState } from 'react';
import { palettes, type Placement, type Finish } from './layout.js';
import { zoneSize } from './lobby.js';

type Room = Placement & { name: string };
const place = (index: number) => 'Zone ' + (Math.floor(index / zoneSize) + 1) + ' · Place ' + (index % zoneSize + 1);

export function ArrangeRoom({ rooms, active, save }: {
  rooms: Room[]; active: string;
  save: (room: string, target: string, finish?: Finish) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, edit] = useState<{ room: string; target: string; finish?: Finish }>();
  useLayoutEffect(() => {
    if (draft && !dialog.current?.open) dialog.current?.showModal();
  }, [draft]);
  const source = rooms.findIndex(room => room.id === draft?.room);
  const target = rooms.findIndex(room => room.id === draft?.target);
  const changed = source >= 0 && target >= 0 && (source !== target || draft?.finish !== rooms[source].finish);
  return <>
    <button className="text-link" type="button" onClick={() => {
      edit({ room: active, target: active, finish: rooms.find(room => room.id === active)?.finish });
    }}>Arrange room</button>
    <dialog className="arrange-room" ref={dialog} aria-labelledby="arrange-title" onClose={event => { if (!event.currentTarget.open) edit(undefined); }}>
      <h2 id="arrange-title">Arrange room</h2>
      {draft && <form className="form" onSubmit={event => {
        event.preventDefault();
        if (!changed) return;
        save(draft.room, draft.target, draft.finish);
        dialog.current?.close();
      }}>
        {source < 0 || target < 0 ? <p role="alert">The room list changed. Close and reopen this window.</p> : <>
          <p><strong>{rooms[source].name}</strong><br/>{place(source)}</p>
          <label>Position<select value={draft.target} onChange={event => edit({ ...draft, target: event.target.value })}>
            {rooms.map((room, i) => <option value={room.id} key={room.id}>{place(i)} · {room.name}</option>)}
          </select></label>
          {target !== source && <small role="status">{rooms[target].name} will move to {place(source)}.</small>}
          <fieldset><legend>Room colors</legend>
            {[undefined, ...palettes].map(item => <label key={item?.name ?? 'auto'}>
              <input type="radio" name="finish" checked={draft.finish === item?.name}
                onChange={() => edit({ ...draft, finish: item?.name })}/>
              {item && <i aria-hidden="true" style={{ background: item.shades[0], borderColor: item.shades[2] }}/>}
              {item?.name ?? 'By position'}
            </label>)}
          </fieldset>
          <small>Changes the floor and tab order in this session. Pinned tabs stay first. Assignments and running jobs stay the same.</small>
        </>}
        <div className="inline wrap">
          <button type="submit" className="button" disabled={!changed}>Apply layout</button>
          <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Cancel</button>
        </div>
      </form>}
    </dialog>
  </>;
}
