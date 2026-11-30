const { useState, useEffect, useRef, useMemo } = React;

        const MotionView = ({ enabled, children, className = "", ...motionProps }) => {
            const MotionDiv = enabled && window.Motion && window.Motion.motion ? window.Motion.motion.div : null;
            return MotionDiv ? <MotionDiv className={className} {...motionProps}>{children}</MotionDiv> : <div className={className}>{children}</div>;
        };

        const isRoomNotRequiredForType = (shiftType) => (
            shiftType === "Noche" || shiftType.includes("Nocturnos") || shiftType.includes("Disponibilidad") || shiftType.includes("Extendido")
        );

        const getAllowedDayTypes = (shiftType) => {
            if (!shiftType) return ['habil', 'sabado', 'domingo', 'festivo'];
            if ((shiftType.includes("Extendido Sabado") || shiftType.includes("Extendido Sábado"))) return ['sabado'];
            if (shiftType.includes("Extendido 1") || shiftType.includes("Extendido 2") || shiftType.includes("Extendido 3")) return ['habil'];
            if (shiftType.includes("Disponibilidad U2")) return ['domingo', 'festivo'];
            if (shiftType.includes("Disponibilidad AM") || shiftType.includes("Disponibilidad PM")) return ['habil'];
            if (shiftType.includes("Fin de semana")) return ['sabado', 'domingo', 'festivo'];
            if (shiftType.includes("Entre semana")) return ['habil'];
            return ['habil', 'sabado', 'domingo', 'festivo'];
        };

        const getRoomRestriction = (room, date, doctorName, doctorsList) => {
            if (!room) return "";
            const dayType = getDayType(date);
            const isSundayOrHoliday = dayType === 'domingo' || dayType === 'festivo';
            const normalizedName = String(doctorName || "").trim().toLocaleUpperCase("es");
            const doctor = doctorsList.find(item => String(item.name || "").trim().toLocaleUpperCase("es") === normalizedName) || {};
            const group = String(doctor.group || doctor.sourceGroup || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
            if (room === "Sala Caderas") return group.includes("caderas") ? "" : "Solo para el grupo de Caderas.";
            if (room === "Sala Sugarbaker EPS" || room === "Sala Sugarbaker Prepagada") return group.includes("sugarbaker") ? "" : "Solo para el grupo de Sugarbaker.";
            if (!date) return "";

            if (room === "Sala 7" && dayType !== 'sabado') return "Solo disponible los sábados.";
            if (["P1", "P2", "P3", "P4", "P5", "P6", "P7", "U"].includes(room) && !isSundayOrHoliday) return "Solo disponible domingos y festivos.";
            if (["Sala CS", "Sala 2", "Sala 3", "Sala 4", "Sala 5", "Sala 6", "Sala 8", "Sala 9"].includes(room) && isSundayOrHoliday) return "No disponible domingos ni festivos.";
            if (room === "Sala Caderas" && !group.includes("caderas")) return "Solo para el grupo de Caderas.";
            if ((room === "Sala Sugarbaker EPS" || room === "Sala Sugarbaker Prepagada") && !group.includes("sugarbaker")) return "Solo para el grupo de Sugarbaker.";
            return "";
        };


        // --- CONFIGURACIONES ---
        const BACKEND_URL = "/api/apps-script";
        const GOOGLE_CLIENT_ID = "984259317461-jdt2jq6fv654n8lkn6347f846e04s0hl.apps.googleusercontent.com";

        const backendRequest = async (url, options, action, timeoutMs) => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            let response;
            try {
                response = await fetch(url, { ...options, signal: controller.signal });
                let result;
                try { result = await response.json(); }
                catch (cause) {
                    if (controller.signal.aborted) throw cause;
                    const error = new Error("El servicio devolvió una respuesta inesperada. No se pudo confirmar el resultado.");
                    error.code = "INVALID_RESPONSE"; throw error;
                }
                if (!response.ok) {
                    const knownCode = ["UPSTREAM_TIMEOUT", "UPSTREAM_CONNECTION", "UPSTREAM_AUTH", "UPSTREAM_HTTP", "UPSTREAM_INVALID_JSON", "UPSTREAM_INVALID_RESPONSE"].includes(result?.code);
                    const error = new Error(knownCode ? result.message : response.status === 401 || response.status === 403 ? "El servicio rechazó el acceso. Revisa tu sesión o contacta al administrador." : "El servicio no pudo completar la solicitud. No se pudo confirmar el resultado.");
                    error.code = knownCode ? result.code : "HTTP_" + response.status;
                    error.requestId = result?.requestId; throw error;
                }
                if (!result || !["success", "error", "pending"].includes(result.status)) { const error = new Error("El servicio no confirmó el resultado de la operación."); error.code = "INVALID_RESPONSE"; throw error; }
                return result;
            } catch (cause) {
                const code = controller.signal.aborted ? "CLIENT_TIMEOUT" : cause.code || "CONNECTION_ERROR";
                console.error("TurnoSync request failed", { action, code, status: response?.status, requestId: cause.requestId || response?.headers?.get("X-TurnoSync-Request-Id") });
                if (cause.code && !controller.signal.aborted) throw cause;
                const error = new Error(controller.signal.aborted ? "La solicitud tardó demasiado. No se pudo confirmar el resultado. Puedes volver a comprobar el mismo lote." : "Se interrumpió la conexión. No se pudo confirmar el resultado. Conservamos los cambios para que puedas volver a comprobarlos.");
                error.code = code; throw error;
            } finally { clearTimeout(timer); }
        };
        let sessionToken = "";
        const backendGet = params => {
            const query = params instanceof URLSearchParams ? params : new URLSearchParams(params);
            return backendRequest(BACKEND_URL + "?" + query.toString(), { method: "GET", headers: { Accept: "application/json", "X-TurnoSync-Session": sessionToken }, cache: "no-store" }, query.get("action"), 280000);
        };
        const backendPost = payload => backendRequest(BACKEND_URL, {
            method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-TurnoSync-Session": sessionToken }, body: JSON.stringify(payload)
        }, payload.action, payload.action === "checkDashboardCollision" ? 90000 : 280000);

        const ALLOWED_EMAILS = ["admin@clinica.com", "tiagobp77@gmail.com", "NUEVO_CORREO@gmail.com"];

        const SHIFT_TYPES = {
            "Entre semana": ["Entre semana AM", "Entre semana PM"],
            "Fin de semana": ["Todo el día", "Fin de semana AM", "Fin de semana PM"],
            "Nocturnos": ["Noche"],
            "Disponibilidad": ["Disponibilidad AM", "Disponibilidad PM", "Disponibilidad Noche", "Disponibilidad U2"],
            "Extendidos": ["Extendido 1", "Extendido 2", "Extendido 3", "Extendido Sábado"]
        };

        const DOCTOR_SCHEDULE_GROUPS = [
            { key: "AM", label: "Médicos de la mañana" },
            { key: "PM", label: "Médicos de la Tarde" },
            { key: "NOCHE", label: "Médicos de la Noche" },
            { key: "EXTENDIDO", label: "Médicos de Extendido" },
            { key: "DISPONIBLE", label: "Médicos disponibles" }
        ];

        const normalizeDoctorSchedule = (value) => String(value || "").trim().toUpperCase();
        const formatDoctorFirstName = (fullName) => {
            const firstName = String(fullName || "").trim().split(/\s+/).filter(Boolean)[0] || "";
            return firstName ? firstName.charAt(0).toLocaleUpperCase("es-CO") + firstName.slice(1).toLocaleLowerCase("es-CO") : "";
        };

        const formatDoctorFullName = (fullName) => String(fullName || "")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(part => part.charAt(0).toLocaleUpperCase("es-CO") + part.slice(1).toLocaleLowerCase("es-CO"))
            .join(" ");

        const formatShiftLabel = (value) => {
            const label = String(value || "").trim();
            const separatorIndex = label.indexOf(" - ");
            return separatorIndex >= 0 ? label.slice(separatorIndex + 3) : label;
        };

        const SHIFT_TIME_RANGES = {
            "Entre semana AM": { start: 7, end: 13 },
            "Entre semana PM": { start: 13, end: 19 },
            "Fin de semana Todo el día": { start: 7, end: 19 },
            "Todo el día": { start: 7, end: 19 },
            "Fin de semana AM": { start: 7, end: 13 },
            "Fin de semana PM": { start: 13, end: 19 },
            "Noche": { start: 19, end: 31 },
            "Disponibilidad AM": { start: 7, end: 13 },
            "Disponibilidad PM": { start: 13, end: 19 },
            "Disponibilidad Noche": { start: 19, end: 31 },
            "Disponibilidad U2": { start: 7, end: 19 },
            "Extendido 1": { start: 19, end: 23 },
            "Extendido 2": { start: 19, end: 23 },
            "Extendido 3": { start: 19, end: 23 },
            "Extendido Sabado": { start: 19, end: 23 },
            "Extendido Sábado": { start: 19, end: 23 }
        };

        const getShiftTimeRange = (shiftType) => SHIFT_TIME_RANGES[formatShiftLabel(shiftType)] || null;
        const shiftRangesOverlap = (first, second) => Boolean(first && second && first.start < second.end && second.start < first.end);
        const specialRoomScope = (room) => /Caderas|Sugarbaker/.test(room || "") ? room : "general";
        const findScheduleConflict = (candidate, existingChanges) => {
            const candidateRange = getShiftTimeRange(candidate.type);
            if (!candidateRange || !candidate.person || !candidate.date) return null;
            return existingChanges.find(change => (
                change.person === candidate.person &&
                change.date === candidate.date &&
                specialRoomScope(change.room) === specialRoomScope(candidate.room) &&
                shiftRangesOverlap(candidateRange, getShiftTimeRange(change.type))
            )) || null;
        };
        const collectBatchConflicts = changes => {
            const groups = new Map();
            const normalize = value => String(value || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
            changes.forEach((change, index) => {
                const range = getShiftTimeRange(change.type);
                if (!range || !change.date || !change.person) return;
                const slots = [["AM", 7, 13], ["PM", 13, 19], ["NOCHE", 19, 31]].filter(([,start,end]) => range.start < end && start < range.end).map(([slot]) => slot);
                slots.forEach(slot => {
                    const entries = [{ kind: "doctor", value: normalize(change.person) + "::" + specialRoomScope(change.room) }];
                    if (!isRoomNotRequiredForType(change.type) && change.room) entries.push({ kind: "room", value: normalize(change.room).replace(/^SALA\s+/, "") });
                    entries.forEach(entry => {
                        const key = JSON.stringify([entry.kind, change.date, entry.value, slot]);
                        if (!groups.has(key)) groups.set(key, { kind: entry.kind, date: change.date, room: change.room, slot, changes: [] });
                        groups.get(key).changes.push({ index, doctor: change.person });
                    });
                });
            });
            return [...groups.values()].filter(group => group.changes.length > 1).map(group => ({
                code: group.kind === "room" ? "BATCH_ROOM_COLLISION" : "BATCH_DOCTOR_COLLISION",
                message: group.kind === "room" ? "Asignaste esta misma sala y jornada a varios cambios. Corrige los cambios antes de continuar." : "Estos cambios asignan actividades simultáneas al mismo médico. Corrige los cambios antes de continuar.",
                details: { date: group.date, room: group.kind === "room" ? group.room : "", slots: [group.slot], doctors: group.changes.map(change => change.doctor), changeIndices: group.changes.map(change => change.index) }
            }));
        };

        const getBogotaTodayString = () => {
            const parts = new Intl.DateTimeFormat("en-CA", {
                timeZone: "America/Bogota",
                year: "numeric",
                month: "2-digit",
                day: "2-digit"
            }).formatToParts(new Date());
            const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
            return values.year + "-" + values.month + "-" + values.day;
        };

        const getCalendarWeekStart = (dateString) => {
            if (!dateString) return "";
            const date = new Date(dateString + "T12:00:00");
            const mondayOffset = (date.getDay() + 6) % 7;
            date.setDate(date.getDate() - mondayOffset);
            return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
        };

        const isSameCalendarWeek = (firstDate, secondDate) => (
            Boolean(firstDate && secondDate) && getCalendarWeekStart(firstDate) === getCalendarWeekStart(secondDate)
        );

        const scrollToFirstValidationError = (rootElement) => {
            window.setTimeout(() => {
                const scope = rootElement || document;
                const field = scope.querySelector('[data-validation-error="true"]');
                if (!field) return;
                field.scrollIntoView({ behavior: "smooth", block: "center" });
                const control = field.querySelector("select, input, textarea, button");
                if (control && !control.disabled) window.setTimeout(() => control.focus({ preventScroll: true }), 350);
            }, 80);
        };

        const getShiftFieldErrors = (shift) => {
            const errors = {};
            if (!shift.person) errors.person = "Debes seleccionar el médico primero";
            if (!shift.type) errors.type = "Debes seleccionar el tipo de jornada";
            if (!shift.date) errors.date = "Debes seleccionar la fecha";
            if (shift.type && !isRoomNotRequiredForType(shift.type) && !shift.room) errors.room = "Debes seleccionar la sala";
            if (shift.repeatToOtherDates && (!shift.additionalDates || shift.additionalDates.length === 0)) errors.additionalDates = "Debes seleccionar al menos una fecha adicional";
            return errors;
        };

        const getMultipleFieldErrors = (lot, draft) => {
            const errors = {};
            if (!lot || !lot.doctor) errors.person = "Debes seleccionar el médico primero";
            if (!draft.type) errors.type = "Debes seleccionar el tipo de jornada";
            if (!draft.date) errors.date = "Debes seleccionar la fecha";
            if (draft.type && !isRoomNotRequiredForType(draft.type) && !draft.room) errors.room = "Debes seleccionar la sala";
            return errors;
        };

        const getMultipleDraftStorageKey = (user) => {
            const identity = user && (user.email || user.name);
            return identity ? "turnosync:multiple-draft:" + String(identity).trim().toLocaleLowerCase("es-CO") : "";
        };

        const DoctorOptions = ({ doctorsList }) => {
            const knownSchedules = DOCTOR_SCHEDULE_GROUPS.map(group => group.key);
            const uncategorized = doctorsList.filter(doctor => !knownSchedules.includes(normalizeDoctorSchedule(doctor.schedule)));
            return (
                <React.Fragment>
                    {DOCTOR_SCHEDULE_GROUPS.map(group => {
                        const doctors = doctorsList.filter(doctor => normalizeDoctorSchedule(doctor.schedule) === group.key);
                        if (doctors.length === 0) return null;
                        return (
                            <optgroup key={group.key} label={group.label}>
                                {doctors.map(doctor => <option key={doctor.name} value={doctor.name}>{doctor.name}</option>)}
                            </optgroup>
                        );
                    })}
                    {uncategorized.length > 0 && (
                        <optgroup label="Otros médicos">
                            {uncategorized.map(doctor => <option key={doctor.name} value={doctor.name}>{doctor.name}</option>)}
                        </optgroup>
                    )}
                </React.Fragment>
            );
        };

        const ROOMS_GROUPED = {
            "Puente Aranda": ["Sala A", "Sala B", "Sala C", "Sala D", "Sala E"],
            "Clínica Universitaria Colombia": ["Sala CS", "Sala 2", "Sala 3", "Sala 4", "Sala 5", "Sala 6", "Sala 7", "Sala 8", "Sala 9", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "U"],
            "Salas de Excelencia": ["Sala Caderas", "Sala Sugarbaker EPS", "Sala Sugarbaker Prepagada"]
        };

        const generateColombianHolidays = (startYear, yearsAhead) => {
            let holidays = [];
            for (let year = startYear; year <= startYear + yearsAhead; year++) {
                const add = (m, d) => holidays.push(`${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
                add(1, 1); add(5, 1); add(7, 20); add(8, 7); add(12, 8); add(12, 25);
                const addEmiliani = (m, d) => {
                    let date = new Date(year, m - 1, d);
                    let day = date.getDay();
                    if (day !== 1) date.setDate(date.getDate() + (day === 0 ? 1 : 8 - day));
                    holidays.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
                };
                addEmiliani(1, 6); addEmiliani(3, 19); addEmiliani(6, 29); addEmiliani(8, 15); addEmiliani(10, 12); addEmiliani(11, 1); addEmiliani(11, 11);

                let a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
                let f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
                let i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
                let m = Math.floor((a + 11 * h + 22 * l) / 451), month = Math.floor((h + l - 7 * m + 114) / 31) - 1, day = ((h + l - 7 * m + 114) % 31) + 1;
                let easter = new Date(year, month, day);
                const addDays = (date, days) => { let res = new Date(date); res.setDate(res.getDate() + days); return res; };
                const formatDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
                const moveToMonday = (date) => { let dateDay = date.getDay(); if (dateDay !== 1) date.setDate(date.getDate() + (dateDay === 0 ? 1 : 8 - dateDay)); return formatDate(date); };

                holidays.push(formatDate(addDays(easter, -3))); holidays.push(formatDate(addDays(easter, -2)));
                holidays.push(moveToMonday(addDays(easter, 39))); holidays.push(moveToMonday(addDays(easter, 60))); holidays.push(moveToMonday(addDays(easter, 68)));
            }
            return holidays;
        };

        const currentYear = new Date().getFullYear();
        const HOLIDAYS = generateColombianHolidays(currentYear - 1, 50);

        const getDayType = (dateString) => {
            if (!dateString) return null;
            if (HOLIDAYS.includes(dateString)) return 'festivo';
            const d = new Date(dateString + 'T12:00:00');
            const day = d.getDay();
            if (day === 0) return 'domingo';
            if (day === 6) return 'sabado';
            return 'habil';
        };


        const isRoomAvailableOnDate = (room, dateString) => {
            if (!room || !dateString) return true;
            const dayType = getDayType(dateString);
            const isSundayOrHoliday = dayType === 'domingo' || dayType === 'festivo';
            const restrictedRooms = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "U"];
            const standardRooms = ["Sala CS", "Sala 2", "Sala 3", "Sala 4", "Sala 5", "Sala 6", "Sala 8", "Sala 9"];

            if (room === "Sala 7") return dayType === 'sabado';
            if (restrictedRooms.includes(room)) return isSundayOrHoliday;
            if (standardRooms.includes(room)) return !isSundayOrHoliday;
            return true;
        };

        // --- ICONOS SVG ---
        const IconActivity = ({size=24}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>;
        const IconAlert = ({size=20, className=""}) => <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>;
        const IconCheck = ({size=20}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>;
        const IconRefresh = ({ size=20, className }) => <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>;
        const IconTrash = ({size=18, className=""}) => <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>;
        const IconUser = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>;
        const IconClock = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>;
        const IconCalendar = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>;
        const IconLayout = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg>;
        const IconChevronDown = ({size=20}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>;
        const IconPlus = ({size=20}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>;
        const IconSave = ({size=20}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>;
        const IconLogOut = ({size=20}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>;
        const IconFileText = ({size=20}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2-2H12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>;
        const IconUserCircle = ({size=24}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="10" r="3"></circle><path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662"></path></svg>;
        const IconMail = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>;
        const IconLock = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>;
        const IconPhone = ({size=16}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>;
        const IconKey = ({size=20, className=""}) => <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"></path></svg>;

        const InstallPrompt = () => {
            const [device, setDevice] = useState(null);
            const [isStandalone, setIsStandalone] = useState(false);

            useEffect(() => {
                const userAgent = window.navigator.userAgent.toLowerCase();
                const isIosDevice = /iphone|ipad|ipod/.test(userAgent);
                const isAndroidDevice = /android/.test(userAgent);

                if (isIosDevice) {
                    setDevice('ios');
                } else if (isAndroidDevice) {
                    setDevice('android');
                }

                const isInstalled = (window.navigator && 'standalone' in window.navigator && window.navigator.standalone) || 
                                    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
                
                setIsStandalone(isInstalled);
            }, []);

            if (!device || isStandalone) return null;

            return (
                <div style={{ backgroundColor: '#ffffff', padding: '16px', borderRadius: '16px', boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)', width: '100%', maxWidth: '448px', textAlign: 'center', border: '1px solid #e2e8f0', marginTop: '24px', position: 'relative', overflow: 'hidden' }}>
                    <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '4px', backgroundColor: '#8CC63F' }}></div>
                    <p style={{ margin: '0 0 8px 0', fontSize: '15px', fontWeight: '600', color: '#1a1a1a' }}>📱 Instala TurnoSync</p>
                    {device === 'ios' ? (
                        <p style={{ margin: 0, fontSize: '14px', color: '#555', lineHeight: '1.4' }}>
                            Toca <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{display: 'inline', margin: '0 2px', verticalAlign: 'text-bottom'}}><circle cx="12" cy="12" r="1.5"></circle><circle cx="19" cy="12" r="1.5"></circle><circle cx="5" cy="12" r="1.5"></circle></svg>, luego el ícono de Compartir <span style={{fontSize: '18px', margin: '0 2px'}}>⍐</span> y abajo selecciona <strong>"Agregar a inicio"</strong> ➕.
                        </p>
                    ) : (
                        <p style={{ margin: 0, fontSize: '14px', color: '#555', lineHeight: '1.4' }}>
                            Toca los tres puntos <strong style={{fontSize: '18px', margin: '0 2px'}}>⋮</strong> en la esquina superior del navegador y selecciona <strong>"Agregar a la pantalla principal"</strong> ➕.
                        </p>
                    )}
                </div>
            );
        };

        const CustomCalendar = ({ value, onChange, allowedTypes, isDateAllowed }) => {
            const [isOpen, setIsOpen] = useState(false);
            const [viewDate, setViewDate] = useState(value ? new Date(value + 'T12:00:00') : new Date());
            const [showYearPicker, setShowYearPicker] = useState(false);
            const [yearPage, setYearPage] = useState(viewDate.getFullYear());
            
            const viewMonth = viewDate.getMonth();
            const viewYear = viewDate.getFullYear();

            useEffect(() => { if (!showYearPicker) setYearPage(viewDate.getFullYear()); }, [viewDate, showYearPicker]);

            const handlePrev = (e) => { e.stopPropagation(); if (showYearPicker) setYearPage(prev => prev - 12); else setViewDate(new Date(viewYear, viewMonth - 1, 1)); };
            const handleNext = (e) => { e.stopPropagation(); if (showYearPicker) setYearPage(prev => prev + 12); else setViewDate(new Date(viewYear, viewMonth + 1, 1)); };

            const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
            const firstDay = new Date(viewYear, viewMonth, 1).getDay();
            const startOffset = (firstDay + 6) % 7; 
            const now = new Date();
            const todayString = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

            const days = Array(startOffset).fill(null);
            for (let i = 1; i <= daysInMonth; i++) days.push(i);
            const MONTH_NAMES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

            return (
                <div className="relative w-full">
                    <div onClick={() => setIsOpen(true)} className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer flex justify-between items-center text-slate-700 hover:bg-slate-100 transition-colors">
                        <span>{value ? value : "Seleccionar fecha..."}</span>
                        <IconCalendar size={18} />
                    </div>
                    {isOpen && (
                        <div className="absolute z-50 mt-1 bg-white border border-slate-200 shadow-2xl rounded-xl p-4 w-72 sm:w-80 left-0">
                            <div className="fixed inset-0 z-40" onClick={(e) => { e.stopPropagation(); setIsOpen(false); setShowYearPicker(false); }}></div>
                            <div className="relative z-50">
                                <div className="flex justify-between items-center mb-4">
                                    <button type="button" onClick={handlePrev} className="p-1.5 hover:bg-slate-100 text-slate-500 rounded-lg font-bold">&lt;</button>
                                    <span onClick={(e) => { e.stopPropagation(); setShowYearPicker(!showYearPicker); }} className="font-bold text-slate-700 capitalize cursor-pointer hover:text-keralty-blue px-2 py-1 rounded hover:bg-slate-50 transition-colors">
                                        {showYearPicker ? `${yearPage - 5} - ${yearPage + 6}` : `${MONTH_NAMES[viewMonth]} ${viewYear}`}
                                    </span>
                                    <button type="button" onClick={handleNext} className="p-1.5 hover:bg-slate-100 text-slate-500 rounded-lg font-bold">&gt;</button>
                                </div>
                                {showYearPicker ? (
                                    <div className="grid grid-cols-3 gap-2">
                                        {Array.from({ length: 12 }, (_, i) => yearPage - 5 + i).map(y => (
                                            <div key={y} onClick={(e) => { e.stopPropagation(); setViewDate(new Date(y, viewMonth, 1)); setShowYearPicker(false); }} className={`h-10 flex items-center justify-center rounded text-sm font-medium cursor-pointer transition-colors ${y === viewYear ? 'bg-keralty-blue text-white shadow-sm' : 'bg-slate-50 text-slate-700 hover:bg-slate-200'}`}>{y}</div>
                                        ))}
                                    </div>
                                ) : (
                                    <>
                                        <div className="grid grid-cols-7 gap-1 mb-2 text-center text-xs font-bold text-slate-400"><div>L</div><div>M</div><div>X</div><div>J</div><div>V</div><div>S</div><div>D</div></div>
                                        <div className="grid grid-cols-7 gap-1">
                                            {days.map((day, idx) => {
                                                if (!day) return <div key={idx}></div>;
                                                const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                                                const dayType = getDayType(dateStr);
                                                const isPast = dateStr < todayString;
                                                const isAllowed = allowedTypes.includes(dayType) && !isPast && (!isDateAllowed || isDateAllowed(dateStr));
                                                
                                                let colorClasses = !isAllowed ? "bg-slate-50 text-slate-300 cursor-not-allowed opacity-40" : 
                                                    (dayType === 'festivo' ? "bg-purple-100 text-purple-800 hover:bg-purple-200 border-purple-200 border" : 
                                                    (dayType === 'domingo' ? "bg-red-100 text-red-800 hover:bg-red-200 border-red-200 border" : 
                                                    (dayType === 'sabado' ? "bg-blue-100 text-blue-800 hover:bg-blue-200 border-blue-200 border" : "bg-white text-slate-700 hover:bg-slate-100 border-slate-200 border")));

                                                if (value === dateStr) colorClasses += " ring-2 ring-keralty-blue ring-offset-1";

                                                return <div key={idx} onClick={(e) => { e.stopPropagation(); if (isAllowed) { onChange(dateStr); setIsOpen(false); } }} className={`h-8 sm:h-9 flex items-center justify-center rounded text-sm font-medium cursor-pointer transition-colors ${colorClasses}`}>{day}</div>;
                                            })}
                                        </div>
                                        <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-2 gap-2 text-[10px] sm:text-xs text-slate-500 font-medium">
                                            <div className="flex items-center"><span className="w-2.5 h-2.5 rounded-full bg-white border border-slate-300 mr-1.5"></span> Hábil</div>
                                            <div className="flex items-center"><span className="w-2.5 h-2.5 rounded-full bg-blue-300 mr-1.5"></span> Sábado</div>
                                            <div className="flex items-center"><span className="w-2.5 h-2.5 rounded-full bg-red-300 mr-1.5"></span> Domingo</div>
                                            <div className="flex items-center"><span className="w-2.5 h-2.5 rounded-full bg-purple-300 mr-1.5"></span> Festivo</div>
                                        </div>
                                        {allowedTypes.length < 4 && (<div className="mt-3 text-[10.5px] text-amber-700 bg-amber-50 p-2 rounded-lg flex items-start leading-tight border border-amber-100"><IconAlert size={14} className="mr-1.5 shrink-0 mt-0.5" /> El tipo de jornada seleccionada aplicó filtros de días a este calendario.</div>)}
                                    </>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            );
        };


        const MultiDateCalendar = ({ selectedDates, onChange, allowedTypes, isDateAllowed }) => {
            const [isOpen, setIsOpen] = useState(false);
            const [viewDate, setViewDate] = useState(new Date());
            const [showYearPicker, setShowYearPicker] = useState(false);
            const [yearPage, setYearPage] = useState(viewDate.getFullYear());

            const viewMonth = viewDate.getMonth();
            const viewYear = viewDate.getFullYear();
            const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
            const firstDay = new Date(viewYear, viewMonth, 1).getDay();
            const startOffset = (firstDay + 6) % 7;
            const today = new Date();
            const todayString = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, '0') + "-" + String(today.getDate()).padStart(2, '0');
            const days = Array(startOffset).fill(null);
            const monthNames = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

            for (let day = 1; day <= daysInMonth; day++) days.push(day);

            useEffect(() => {
                if (!showYearPicker) setYearPage(viewDate.getFullYear());
            }, [viewDate, showYearPicker]);

            const toggleDate = (dateString) => {
                const nextDates = selectedDates.includes(dateString)
                    ? selectedDates.filter(date => date !== dateString)
                    : [...selectedDates, dateString].sort();
                onChange(nextDates);
            };

            const handlePrev = () => {
                if (showYearPicker) setYearPage(current => current - 12);
                else setViewDate(new Date(viewYear, viewMonth - 1, 1));
            };

            const handleNext = () => {
                if (showYearPicker) setYearPage(current => current + 12);
                else setViewDate(new Date(viewYear, viewMonth + 1, 1));
            };

            return (
                <div className="relative">
                    <button type="button" onClick={() => setIsOpen(true)} className="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-lg flex justify-between items-center text-left text-slate-700 hover:bg-slate-50 transition-colors">
                        <span>{selectedDates.length ? selectedDates.length + " fecha(s) adicional(es) seleccionada(s)" : "Seleccionar fechas adicionales..."}</span>
                        <IconCalendar size={18} />
                    </button>
                    {isOpen && (
                        <div className="absolute z-50 mt-1 bg-white border border-slate-200 shadow-2xl rounded-xl p-4 w-72 sm:w-80 left-0">
                            <div className="fixed inset-0 z-40" onClick={() => { setIsOpen(false); setShowYearPicker(false); }}></div>
                            <div className="relative z-50">
                                <div className="flex justify-between items-center mb-3">
                                    <button type="button" onClick={handlePrev} className="p-1.5 hover:bg-slate-100 text-slate-500 rounded-lg font-bold">&lt;</button>
                                    <button type="button" onClick={() => setShowYearPicker(!showYearPicker)} className="font-bold text-slate-700 capitalize hover:text-keralty-blue px-2 py-1 rounded hover:bg-slate-50 transition-colors">
                                        {showYearPicker ? (yearPage - 5) + " - " + (yearPage + 6) : monthNames[viewMonth] + " " + viewYear}
                                    </button>
                                    <button type="button" onClick={handleNext} className="p-1.5 hover:bg-slate-100 text-slate-500 rounded-lg font-bold">&gt;</button>
                                </div>
                                {showYearPicker ? (
                                    <div className="grid grid-cols-3 gap-2">
                                        {Array.from({ length: 12 }, (_, index) => yearPage - 5 + index).map(year => (
                                            <button type="button" key={year} onClick={() => { setViewDate(new Date(year, viewMonth, 1)); setShowYearPicker(false); }} className={`h-10 rounded text-sm font-medium transition-colors ${year === viewYear ? 'bg-keralty-blue text-white shadow-sm' : 'bg-slate-50 text-slate-700 hover:bg-slate-200'}`}>{year}</button>
                                        ))}
                                    </div>
                                ) : (
                                    <>
                                        <p className="text-xs text-slate-500 mb-3 leading-relaxed">Selecciona todos los días en los que se repetirá exactamente este cambio. Puedes navegar entre meses.</p>
                                        <div className="grid grid-cols-7 gap-1 mb-2 text-center text-xs font-bold text-slate-400"><div>L</div><div>M</div><div>X</div><div>J</div><div>V</div><div>S</div><div>D</div></div>
                                        <div className="grid grid-cols-7 gap-1">
                                            {days.map((day, index) => {
                                                if (!day) return <div key={index}></div>;
                                                const dateString = viewYear + "-" + String(viewMonth + 1).padStart(2, '0') + "-" + String(day).padStart(2, '0');
                                                const canSelect = allowedTypes.includes(getDayType(dateString)) && dateString >= todayString && (!isDateAllowed || isDateAllowed(dateString));
                                                const isSelected = selectedDates.includes(dateString);
                                                const classes = !canSelect
                                                    ? "bg-slate-50 text-slate-300 cursor-not-allowed opacity-40"
                                                    : (isSelected ? "bg-keralty-green text-white ring-2 ring-keralty-green ring-offset-1" : "bg-white text-slate-700 hover:bg-slate-100 border border-slate-200");

                                                return <button type="button" key={index} disabled={!canSelect} onClick={() => toggleDate(dateString)} className={`h-8 sm:h-9 flex items-center justify-center rounded text-sm font-medium transition-colors ${classes}`}>{day}</button>;
                                            })}
                                        </div>
                                        {selectedDates.length > 0 && (
                                            <button type="button" onClick={() => onChange([])} className="mt-3 text-xs font-medium text-red-600 hover:text-red-700">Limpiar fechas adicionales</button>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>
                    )}
                    {selectedDates.length > 0 && (
                        <p className="mt-2 text-xs text-slate-500 leading-relaxed">{selectedDates.join(", ")}</p>
                    )}
                </div>
            );
        };

        const Toast = ({ message, type, onClose }) => {
            useEffect(() => { const timer = setTimeout(onClose, 4000); return () => clearTimeout(timer); }, [onClose]);
            const bgColor = type === 'error' ? 'bg-red-500' : (type === 'warning' ? 'bg-amber-500' : 'bg-keralty-green');
            const Icon = type === 'error' || type === 'warning' ? IconAlert : IconCheck;
            return <div className={`fixed bottom-4 right-4 ${bgColor} text-white px-4 py-3 rounded-lg shadow-lg flex items-center space-x-2 animate-bounce-short z-50`}><Icon /><span className="font-medium">{message}</span></div>;
        };

        const ShiftEntry = ({ shift, index, updateShift, removeShift, doctorsList, isLoadingDoctors, errors = {}, validationCycle }) => {
            const isRoomNotRequired = isRoomNotRequiredForType(shift.type);
            const currentDayType = getDayType(shift.date);
            const allowedDays = getAllowedDayTypes(shift.type);
            const additionalDates = shift.additionalDates || [];
            const additionalDatesKey = additionalDates.join("|");
            const errorClass = (field) => errors[field] ? "field-error field-error-shake" : "";
            const visibleShiftType = formatShiftLabel(shift.type);
            const sameWeekRepeatTypes = ["Entre semana AM", "Entre semana PM", "Extendido 1", "Extendido 2", "Extendido 3"];
            const repeatMustStayInWeek = sameWeekRepeatTypes.includes(visibleShiftType);
            const repeatBlockedByWeekend = shift.type.includes("Fin de semana");
            const roomRestriction = shift.room && !isRoomNotRequired
                ? getRoomRestriction(shift.room, shift.date, shift.person, doctorsList)
                : "";
            const hasCompleteBase = Boolean(
                shift.person &&
                shift.type &&
                shift.date &&
                (isRoomNotRequired || shift.room) &&
                allowedDays.includes(currentDayType) &&
                !roomRestriction &&
                (isRoomNotRequired || isRoomAvailableOnDate(shift.room, shift.date))
            );
            const canEnableRepeat = hasCompleteBase && !repeatBlockedByWeekend;
            const repeatAllowedDays = repeatMustStayInWeek ? ["habil"] : allowedDays;

            useEffect(() => {
                if (isRoomNotRequired && shift.room !== "") updateShift(shift.id, "room", "");
                if (shift.date && !allowedDays.includes(currentDayType)) updateShift(shift.id, "date", "");
                if (shift.room && getRoomRestriction(shift.room, shift.date, shift.person, doctorsList)) updateShift(shift.id, "room", "");
            }, [shift.type, shift.date, shift.person, isRoomNotRequired, currentDayType]);

            useEffect(() => {
                const validAdditionalDates = additionalDates.filter(date => (
                    date !== shift.date &&
                    repeatAllowedDays.includes(getDayType(date)) &&
                    (!repeatMustStayInWeek || isSameCalendarWeek(date, shift.date)) &&
                    (isRoomNotRequired || !shift.room || isRoomAvailableOnDate(shift.room, date))
                ));
                if (validAdditionalDates.length !== additionalDates.length) updateShift(shift.id, "additionalDates", validAdditionalDates);
            }, [shift.date, shift.type, shift.room, isRoomNotRequired, additionalDatesKey]);

            useEffect(() => {
                if (!canEnableRepeat && (shift.repeatToOtherDates || additionalDates.length > 0)) {
                    updateShift(shift.id, "repeatToOtherDates", false);
                    updateShift(shift.id, "additionalDates", []);
                }
            }, [canEnableRepeat]);

            return (
                <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-100 mb-4 transition-all hover:shadow-md">
                    <div className="flex justify-between items-center mb-4 pb-2 border-b border-slate-50">
                        <h4 className="font-semibold text-keralty-blue flex items-center"><span className="text-keralty-green mr-2"><IconActivity /></span>Cambio de Turno #{index + 1}</h4>
                        {index > 0 && <button type="button" onClick={() => removeShift(shift.id)} className="text-red-400 hover:text-red-600 p-1 rounded-full hover:bg-red-50 transition-colors"><IconTrash /></button>}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                        <div className="space-y-2" data-validation-error={errors.person ? "true" : undefined}>
                            <label className="text-sm font-medium text-slate-600 flex items-center"><span className="text-slate-400 mr-1"><IconUser /></span> Persona Asignada</label>
                            <div className="relative">
                                <select key={"person-" + validationCycle} value={shift.person} onChange={(event) => updateShift(shift.id, "person", event.target.value)} className={`w-full pl-3 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue appearance-none text-slate-700 ${errorClass("person")}`}>
                                    <option value="">{isLoadingDoctors ? "Cargando..." : "Seleccione..."}</option>
                                    <DoctorOptions doctorsList={doctorsList} />
                                </select>
                                <span className="absolute right-3 top-3 text-slate-400 pointer-events-none"><IconChevronDown /></span>
                            </div>
                            {errors.person && <p className="text-xs font-semibold text-red-600">{errors.person}</p>}
                        </div>

                        <div className="space-y-2" data-validation-error={errors.type ? "true" : undefined}>
                            <label className="text-sm font-medium text-slate-600 flex items-center"><span className="text-slate-400 mr-1"><IconClock /></span> Tipo de Jornada</label>
                            <div className="relative">
                                <select key={"type-" + validationCycle} value={shift.type} onChange={(event) => updateShift(shift.id, "type", event.target.value)} className={`w-full pl-3 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue appearance-none text-slate-700 ${errorClass("type")}`}>
                                    <option value="">Seleccione jornada...</option>
                                    {Object.entries(SHIFT_TYPES).map(([category, types]) => <optgroup key={category} label={category}>{types.map(type => <option key={type} value={category + " - " + type}>{type}</option>)}</optgroup>)}
                                </select>
                                <span className="absolute right-3 top-3 text-slate-400 pointer-events-none"><IconChevronDown /></span>
                            </div>
                            {errors.type && <p className="text-xs font-semibold text-red-600">{errors.type}</p>}
                        </div>

                        <div className="space-y-2" data-validation-error={errors.date ? "true" : undefined}>
                            <label className="text-sm font-medium text-slate-600 flex items-center"><span className="text-slate-400 mr-1"><IconCalendar /></span> Fecha del Turno</label>
                            <div key={"date-" + validationCycle} className={`rounded-lg ${errorClass("date")}`}>
                                <CustomCalendar value={shift.date} onChange={(date) => updateShift(shift.id, "date", date)} allowedTypes={allowedDays} />
                            </div>
                            {errors.date && <p className="text-xs font-semibold text-red-600">{errors.date}</p>}
                        </div>

                        <div className="space-y-2" data-validation-error={errors.room ? "true" : undefined}>
                            <label className="text-sm font-medium text-slate-600 flex items-center"><span className="text-slate-400 mr-1"><IconLayout /></span> Sala Asignada</label>
                            <div className="relative">
                                <select key={"room-" + validationCycle} value={shift.room} onChange={(event) => updateShift(shift.id, "room", event.target.value)} disabled={isRoomNotRequired} className={`w-full pl-3 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue appearance-none text-slate-700 ${isRoomNotRequired ? "opacity-50 cursor-not-allowed bg-slate-200" : ""} ${errorClass("room")}`}>
                                    <option value="">{isRoomNotRequired ? "No aplica" : "Seleccione sala..."}</option>
                                    {Object.entries(ROOMS_GROUPED).map(([groupName, rooms]) => (
                                        <optgroup key={groupName} label={groupName}>
                                            {rooms.map(room => {
                                                const reason = getRoomRestriction(room, shift.date, shift.person, doctorsList);
                                                return <option key={room} value={room} disabled={Boolean(reason)}>{room}{reason ? " (" + reason + ")" : ""}</option>;
                                            })}
                                        </optgroup>
                                    ))}
                                </select>
                                <span className="absolute right-3 top-3 text-slate-400 pointer-events-none"><IconChevronDown /></span>
                            </div>
                            {errors.room && <p className="text-xs font-semibold text-red-600">{errors.room}</p>}
                        </div>

                        <div className="md:col-span-2 lg:col-span-4 border-t border-slate-100 pt-5">
                            <label className={`flex items-start gap-3 text-sm font-medium ${canEnableRepeat ? "cursor-pointer text-slate-700" : "cursor-not-allowed text-slate-400"}`}>
                                <input type="checkbox" checked={Boolean(shift.repeatToOtherDates)} disabled={!canEnableRepeat} onChange={(event) => {
                                    updateShift(shift.id, "repeatToOtherDates", event.target.checked);
                                    if (!event.target.checked) updateShift(shift.id, "additionalDates", []);
                                }} className="mt-0.5 w-4 h-4 text-keralty-blue rounded border-slate-300 focus:ring-keralty-blue disabled:opacity-40 disabled:cursor-not-allowed" />
                                <span>¿Quieres repetir este cambio en otras fechas?</span>
                            </label>
                            {!hasCompleteBase && <p className="mt-2 ml-7 text-xs text-amber-700">Completa primero médico, jornada, fecha y sala para habilitar esta opción.</p>}
                            {hasCompleteBase && repeatBlockedByWeekend && <p className="mt-2 ml-7 text-xs text-amber-700">Esta opción no está disponible para jornadas de fin de semana porque la sala puede cambiar cada día.</p>}
                            {shift.repeatToOtherDates && (
                                <>
                                    <p className="mt-2 ml-7 text-xs leading-relaxed text-slate-500">Esta opción te permite elegir múltiples días rápidamente sin necesidad de hacer los cambios uno por uno; la misma persona, el mismo tipo de jornada y la misma sala se conservarán al repetir fechas. Si quieres hacer cambios múltiples con diferentes salas y diferentes médicos, usa la opción de Cambios Múltiples en el menú anterior.</p>
                                    <div key={"additional-" + validationCycle} data-validation-error={errors.additionalDates ? "true" : undefined} className={`mt-4 p-4 bg-blue-50/60 border border-blue-100 rounded-lg ${errorClass("additionalDates")}`}>
                                    <label className="text-sm font-medium text-keralty-blue block mb-2">Fechas adicionales</label>
                                    <MultiDateCalendar
                                        selectedDates={additionalDates}
                                        onChange={(dates) => updateShift(shift.id, "additionalDates", dates)}
                                        allowedTypes={repeatAllowedDays}
                                        isDateAllowed={(date) => (
                                            date !== shift.date &&
                                            (!repeatMustStayInWeek || isSameCalendarWeek(date, shift.date)) &&
                                            (isRoomNotRequired || !shift.room || isRoomAvailableOnDate(shift.room, date))
                                        )}
                                    />
                                    {repeatMustStayInWeek && <p className="mt-2 text-xs text-slate-500">Solo puedes elegir días hábiles de la misma semana de la fecha inicial.</p>}
                                    {errors.additionalDates && <p className="mt-2 text-xs font-semibold text-red-600">{errors.additionalDates}</p>}
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            );
        };


        const DashboardChoices = ({ onChoose }) => (
            <section className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="bg-keralty-blue px-6 py-4 flex items-center">
                    <span className="text-keralty-green mr-2"><IconFileText /></span>
                    <h2 className="text-lg font-semibold text-white">Nuevas Solicitudes</h2>
                </div>
                <div className="p-6 bg-slate-50">
                    <p className="text-sm text-slate-600 mb-5">Elige cómo quieres registrar tus cambios de turno.</p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <button type="button" onClick={() => onChoose('offers')} className="action-card text-left bg-white border border-slate-200 rounded-lg p-6"><h3 className="text-lg font-bold text-keralty-blue">OFERTAR SALAS</h3><p>Publica una sala tuya o acepta una del equipo.</p></button>
                        <button type="button" onClick={() => onChoose('individual')} className="action-card text-left bg-white border border-slate-200 rounded-lg p-6 focus:outline-none focus:ring-2 focus:ring-keralty-blue">
                            <span className="w-11 h-11 rounded-lg bg-blue-50 text-keralty-blue flex items-center justify-center mb-4"><IconFileText size={22} /></span>
                            <h3 className="text-lg font-bold text-keralty-blue">Realizar Cambios Individuales</h3>
                            <p className="mt-2 text-sm text-slate-500 leading-relaxed">Registra uno o varios cambios con el formato habitual.</p>
                        </button>
                        <button type="button" onClick={() => onChoose('multiple')} className="action-card text-left bg-white border border-slate-200 rounded-lg p-6 focus:outline-none focus:ring-2 focus:ring-keralty-green">
                            <span className="w-11 h-11 rounded-lg bg-green-50 text-keralty-green flex items-center justify-center mb-4"><IconCalendar size={22} /></span>
                            <h3 className="text-lg font-bold text-keralty-blue">Realizar Cambios Múltiples</h3>
                            <p className="mt-2 text-sm text-slate-500 leading-relaxed">Crea varios turnos en bloque para un mismo médico, combina distintas fechas, salas y jornadas, y agrega varios grupos con médicos diferentes antes de guardar y enviar.</p>
                        </button>
                        <button type="button" onClick={() => onChoose('schedule')} className="action-card text-left bg-white border border-slate-200 rounded-lg p-6 focus:outline-none focus:ring-2 focus:ring-keralty-blue">
                            <span className="w-11 h-11 rounded-lg bg-cyan-50 text-cyan-700 flex items-center justify-center mb-4"><IconLayout size={22} /></span>
                            <h3 className="text-lg font-bold text-keralty-blue">Cuadro de Turnos</h3>
                            <p className="mt-2 text-sm text-slate-500 leading-relaxed">Consulta el cuadro mensual generado, filtra por jornada o médico y distingue los cambios realizados desde la app.</p>
                        </button>
                    </div>
                </div>
            </section>
        );

        const OPERATIONAL_PROTOCOL = [
    {
        "id": "cardiovascular",
        "label": "Cirugía Cardiovascular",
        "guide": "Validar en bandeja de entrada del correo de ayudantes la existencia de solicitudes de ayudantía para el servicio de Cirugía Cardiovascular a la fecha. En caso afirmativo cubrir con la primera sala libre disponible teniendo como prioridad la misma sede y como último recurso el médico disponible."
    },
    {
        "id": "minor-procedures",
        "label": "Procedimientos Menores",
        "guide": "Verificar si existen intervenciones programadas de Cirugía de Mano o pacientes de Medicina Prepagada de cualquier especialidad. En caso afirmativo cubrir con la primera sala libre disponible teniendo como prioridad la misma sede y como último recurso el médico disponible."
    },
    {
        "id": "excellence",
        "label": "Cambios por grupos de excelencia",
        "guide": "Verificar si existen intervenciones programadas de grupos de excelencia y en caso afirmativo informar el cambio de salas correspondiente según sea el caso."
    },
    {
        "id": "personnel",
        "label": "Novedades de Personal",
        "guide": "Consignar reportes pendientes de ausentismo laboral (incapacidades médicas, licencias o calamidades). En caso de ser necesario cubrir con la primera sala libre disponible teniendo como prioridad la misma sede y como último recurso el médico disponible."
    },
    {
        "id": "free-rooms",
        "label": "Salas Libres",
        "guide": "Notificar las salas libres en ambas sedes exclusivamente cuando no existan demandas asistenciales o coberturas pendientes por suplir con dichas salas."
    },
    {
        "id": "other",
        "label": "Otros",
        "guide": "Notificar cualquier otro cambio operativo pertinente para conocimiento general del grupo."
    }
];

        const createOperationalConsiderations = () => Object.fromEntries(OPERATIONAL_PROTOCOL.map(item => [item.id, { selected: false, text: "" }]));

        const buildOrganizationMessage = (organizationText, considerations) => {
            const selected = OPERATIONAL_PROTOCOL.filter(item => considerations[item.id].selected);
            const missing = selected.filter(item => !considerations[item.id].text.trim()).map(item => item.id);
            if (missing.length) return { text: "", missing };
            const content = selected.map(item => "*" + item.label + ":*\n" + considerations[item.id].text).join("\n\n");
            return { text: organizationText + (selected.length ? "\n\n> CONSIDERACIONES OPERATIVAS:\n\n" + content : ""), missing: [] };
        };

        const organizationWhatsAppUrl = text => "https://wa.me/?text=" + encodeURIComponent(text);

        const TomorrowOrganization = ({ setToast }) => {
            const [organization, setOrganization] = useState(null);
            const [organizationText, setOrganizationText] = useState("");
            const [considerations, setConsiderations] = useState(createOperationalConsiderations);

            const [reviewedRooms, setReviewedRooms] = useState(false);
            const [missingConsiderations, setMissingConsiderations] = useState([]);
            const updateConsideration = (id, patch) => {
                setConsiderations(current => ({ ...current, [id]: { ...current[id], ...patch } }));
                setMissingConsiderations(current => current.filter(itemId => itemId !== id));

            };
            const [loading, setLoading] = useState(false);
            const generate = async () => {
                setLoading(true);
                setOrganization(null);
                setReviewedRooms(false);
                setConsiderations(createOperationalConsiderations());
                setMissingConsiderations([]);

                try {
                    const result = await backendGet({ action: "getTomorrowOrganization" });
                    if (result.status !== "success") throw new Error(result.message || "No fue posible generar la organización.");
                    setOrganization(result);
                    setOrganizationText(result.text || "");
                } catch (error) {
                    setToast({ message: error.message, type: "error" });
                } finally { setLoading(false); }
            };
            const saveAndShare = async () => {
                if (loading) return;
                const message = buildOrganizationMessage(organizationText, considerations);
                setMissingConsiderations(message.missing);
                if (message.missing.length) {

                    setToast({ message: "Completa las consideraciones seleccionadas o desmárcalas antes de enviar.", type: "error" });
                    return;
                }
                setLoading(true);
                try {
                    const fresh = await backendGet({ action: "getTomorrowOrganization" });
                    if (fresh.status !== "success") throw new Error(fresh.message || "No se pudo verificar la agenda.");
                    if (fresh.date !== organization.date || fresh.text !== organization.text ||
                        JSON.stringify(fresh.releases) !== JSON.stringify(organization.releases)) {
                        setReviewedRooms(false);

                        setOrganization(fresh);
                        setOrganizationText(fresh.text);
                        setToast({message:"La agenda cambió. Revisa la organización actualizada antes de compartir.",type:"error"});
                        return;
                    }
                    if ((fresh.releases || []).length && !reviewedRooms) return;
                } catch (error) {

                    setToast({message:error.message,type:"error"});
                    return;
                } finally {setLoading(false);}
                const url = organizationWhatsAppUrl(message.text);

                window.location.assign(url);
            };
            return <section className="mb-3" aria-label="Organización para mañana">
                <button type="button" onClick={generate} disabled={loading} className="w-full sm:w-auto px-4 py-3 rounded-lg bg-keralty-blue text-white text-xs font-bold disabled:opacity-60">{loading ? "GENERANDO ORGANIZACIÓN…" : "GENERAR ORGANIZACIÓN PARA MAÑANA"}</button>
                {organization && <div className="mt-3 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <p className="text-sm font-bold text-keralty-blue">{organization.heading}</p>
                    {(organization.releases || []).length > 0 && <aside role="alert" className="rounded-lg border border-amber-500 p-3">
                        <strong>Salas libres por omisión de alertas de cruce</strong>
                        <p>Verifica en el programa quirúrgico que estas salas no tengan procedimientos pendientes de cobertura.</p>
                        <ul>{organization.releases.map(item => <li key={item.id} className="my-2">
                            <b>Sala {item.code} · {item.site} · {item.slot}</b><br/>
                            {item.date} · {item.doctor} pasó a {item.newRoom} ({item.journey}). Cedió el turno {item.origin}.
                        </li>)}</ul>
                        <label><input type="checkbox" checked={reviewedRooms} onChange={e=>{setReviewedRooms(e.target.checked);}}/> Verifiqué estas salas en el programa quirúrgico</label>
                    </aside>}
                    <label htmlFor="tomorrow-organization" className="block text-sm font-bold text-slate-700">Organización generada</label>
                    <textarea id="tomorrow-organization" value={organizationText} onChange={event => { setOrganizationText(event.target.value);  }} rows={18} className="block w-full rounded-lg border border-slate-300 p-3 text-sm leading-relaxed resize-y" />
                    <fieldset className="space-y-3">
                        <legend className="text-sm font-bold text-keralty-blue">PROTOCOLO DE VALIDACIÓN</legend>
                        <p className="text-xs text-slate-500">Consideraciones operativas: revisa cada punto y selecciona solo los temas que incluirás en el mensaje.</p>
                        {OPERATIONAL_PROTOCOL.map(item => <div key={item.id} className="rounded-lg border border-slate-200 p-3">
                            <label htmlFor={"protocol-" + item.id} className="flex items-center gap-2 text-sm font-bold text-slate-700 cursor-pointer">
                                <input id={"protocol-" + item.id} type="checkbox" checked={considerations[item.id].selected} onChange={event => updateConsideration(item.id, { selected: event.target.checked })} aria-describedby={"guide-" + item.id} className="rounded text-keralty-blue" />
                                {item.label}
                            </label>
                            <p id={"guide-" + item.id} className="mt-1 text-xs text-slate-500 leading-relaxed">{item.guide}</p>
                            {considerations[item.id].selected && <div className="mt-2">
                                <label htmlFor={"consideration-" + item.id} className="block text-xs font-semibold text-slate-600">Consideración: {item.label}</label>
                                <textarea id={"consideration-" + item.id} value={considerations[item.id].text} onChange={event => updateConsideration(item.id, { text: event.target.value })} rows={3} aria-invalid={missingConsiderations.includes(item.id)} aria-describedby={missingConsiderations.includes(item.id) ? "error-" + item.id : undefined} className="mt-1 block w-full rounded-lg border border-slate-300 p-3 text-sm leading-relaxed resize-y" />
                                {missingConsiderations.includes(item.id) && <p id={"error-" + item.id} role="alert" className="mt-1 text-xs text-red-600">Escribe una consideración o desmarca este ítem antes de enviar.</p>}
                            </div>}
                        </div>)}
                    </fieldset>
                    <p className="text-xs text-slate-500">Revisa el texto. WhatsApp se abrirá para que elijas el chat o grupo y confirmes el envío.</p>
                    <button type="button" onClick={saveAndShare} disabled={loading || !organizationText.trim() || ((organization.releases || []).length > 0 && !reviewedRooms)} className="w-full sm:w-auto px-4 py-3 rounded-lg bg-keralty-green text-white text-xs font-bold disabled:opacity-60">GUARDAR Y ENVIAR</button>
                </div>}
            </section>;
        };

        const formatCollisionAssignment = item => {
            const label = item.kind === "availability" ? "Disponibilidad" : (item.kind === "room" ? "Sala " : "") + item.code;
            return label + " (" + item.slots.join("/").replace("NIGHT", "NOCHE") + ")";
        };
        const collisionRestrictionMessage = conflict => {
            if ((conflict.assignments || []).some(item => ["availability", "nightAvailability", "u2"].includes(item.kind))) return "Las disponibilidades no pueden considerarse libres en ningún caso. Este cruce no puede validarse mediante la excepción por sala libre. Debes corregir la fecha o, en su defecto, cambiar primero la disponibilidad antes de realizar un cambio en esta fecha.";
            if ((conflict.assignments || []).some(item => item.kind === "night")) return "Los turnos de noche no pueden considerarse libres en ningún caso. Este cruce no puede validarse mediante la excepción por sala libre. Debes corregir la fecha o, en su defecto, cambiar primero el turno de noche antes de realizar un cambio en esta fecha.";
            return "Este cruce requiere corregir el cambio; no admite la excepción por sala libre.";
        };

        const DashboardLoading = ({ phase }) => {
            const dialogRef = useRef(null);
            useEffect(() => {
                const previous = document.activeElement;
                const overflow = document.body.style.overflow;
                document.body.style.overflow = "hidden";
                dialogRef.current?.focus();
                const preventLeave = event => { event.preventDefault(); event.returnValue = ""; };
                window.addEventListener("beforeunload", preventLeave);
                return () => { document.body.style.overflow = overflow; window.removeEventListener("beforeunload", preventLeave); previous?.focus?.(); };
            }, []);
            return <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4" style={{ zIndex: 100 }}>
                <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="dashboard-loading-title" aria-describedby="dashboard-loading-message" aria-busy="true" onKeyDown={event => { if (["Tab", "Escape"].includes(event.key)) { event.preventDefault(); event.stopPropagation(); } }} className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6 text-center" style={{ maxHeight: "90dvh", overflowY: "auto" }}>
                    <div className="loading-dots mb-3" aria-hidden="true"><span></span><span></span><span></span></div>
                    <h3 id="dashboard-loading-title" className="text-lg font-bold text-keralty-blue mb-2">{phase === "applying" ? "Aplicando cambios" : "Validando cambios"}</h3>
                    <p id="dashboard-loading-message" className="text-sm text-slate-600" role="status">{phase === "applying" ? "TurnoSync está enviando los cambios y actualizando el cuadro de turnos." : "TurnoSync está verificando el cuadro de turnos, leyendo las asignaciones y buscando posibles cruces. Esto puede tardar unos momentos."}</p>
                </div>
            </div>;
        };

        const ScheduleDashboard = ({ onBack, setToast, offersMode=false }) => {
            const [picked,setPicked] = useState([]);
            const [offerDecision,setOfferDecision] = useState(null);
            const [offerBusy,setOfferBusy] = useState(false);
            const requestSeq = useRef(0);
            const offerAction = async data => {
                const result=await backendPost(data);
                if(result.status!=="success") {const error=new Error(result.message || "La oferta no está disponible."); error.result=result;throw error;}
                return result;
            };
            const [dashboard, setDashboard] = useState(null);
            const [isLoading, setIsLoading] = useState(true);
            const [error, setError] = useState("");
            const [selectedMonth, setSelectedMonth] = useState("");
            const [journey, setJourney] = useState("TODAS");
            const [doctorSearch, setDoctorSearch] = useState("");
            const [hideWeekends, setHideWeekends] = useState(false);
            const [specialOnly, setSpecialOnly] = useState(false);
            const [isCollapsed, setIsCollapsed] = useState(false);

            const loadDashboard = async (month = selectedMonth) => {
                setIsLoading(true);
                setError("");
                const seq=++requestSeq.current;
                try {
                    const params = { action: offersMode?"offerBoard":"getDashboard" };
                    if (month) params.month = month;
                    const result = offersMode?await offerAction(params):await backendGet(params);
                    if(seq!==requestSeq.current) return;
                    if (result.status !== "success") throw new Error(result.message || "No fue posible cargar el cuadro");
                    if(offersMode) setPicked(prev=>prev.filter(p=>result.choices.some(c=>c.fingerprint===p.fingerprint)));
                    setDashboard(result);
                    setSelectedMonth(result.month);
                } catch (loadError) {
                    const message = loadError.message || "No fue posible cargar el cuadro de turnos.";
                    setError(message);
                    setToast({ message, type: "error" });
                } finally {
                    setIsLoading(false);
                }
            };

            useEffect(() => { loadDashboard(""); }, []);
            useEffect(()=>{
                if(!offersMode || !selectedMonth || offerBusy || offerDecision) return;
                const timer=setInterval(()=>{if(document.visibilityState==="visible") loadDashboard(selectedMonth);},60000);
                return ()=>clearInterval(timer);
            },[offersMode,selectedMonth,offerBusy,offerDecision]);
            const offerCommand=async(data)=>{
                if(offerBusy) return;
                setOfferBusy(true);
                try {
                    const result=await offerAction(data);
                    if(data.action==="previewOffer"){
                        setOfferDecision({offer:dashboard.offers.find(o=>o.id===data.offerId),expectedState:result.changes[0].expectedState,authorization:data.roomFreeAuthorization});
                    } else {
                        setOfferDecision(null);setPicked([]);
                        await loadDashboard(selectedMonth);
                    }
                }catch(error){
                    const conflict=error.result?.details?.conflicts?.[0];
                    if(data.action==="previewOffer" && conflict?.eligible) {
                        setOfferDecision({offer:dashboard.offers.find(o=>o.id===data.offerId),conflict});
                    }else setToast({message:error.message,type:"error"});
                }finally{setOfferBusy(false);}
            };
            const selectRoom=choice=>setPicked(prev=>prev.some(p=>p.fingerprint===choice.fingerprint)?prev.filter(p=>p.fingerprint!==choice.fingerprint):[...prev,choice]);

            const visibleDays = useMemo(() => {
                if (!dashboard) return [];
                return dashboard.days.filter(day => !hideWeekends || !day.isWeekend);
            }, [dashboard, hideWeekends]);

            const visibleRows = useMemo(() => {
                if (!dashboard) return [];
                const query = doctorSearch.trim().toLocaleUpperCase("es-CO");
                return dashboard.rows.filter(row => {
                    const section = String(row.section || "").toLocaleUpperCase("es-CO");
                    const isSpecial = section.includes("GRUPO");
                    if (specialOnly && !isSpecial) return false;
                    if (query && !String(row.doctor || "").toLocaleUpperCase("es-CO").includes(query)) return false;
                    if (journey === "TODAS") return true;
                    if (journey === "ESPECIALES") return isSpecial;
                    if (isSpecial) return false;
                    if (journey === "AM") return section.includes("MAÑANA");
                    if (journey === "PM") return section.includes("TARDE");
                    if (journey === "NOCHE") return section.includes("NOCHE");
                    if (journey === "EXTENDIDO") return section.includes("EXTENDIDO");
                    if (journey === "DISPONIBLE") return section.includes("DISPONIBLE");
                    return true;
                });
            }, [dashboard, doctorSearch, journey, specialOnly]);

            const rowGroups = useMemo(() => {
                const groups = [];
                visibleRows.forEach(row => {
                    const key = `${row.section}::${row.doctor}`;
                    const current = groups[groups.length - 1];
                    if (current && current.key === key) current.rows.push(row);
                    else groups.push({ key, doctor: row.doctor, section: row.section, rows: [row] });
                });
                return groups;
            }, [visibleRows]);

            const availableMonths = dashboard?.availableMonths?.length
                ? dashboard.availableMonths
                : (dashboard ? [{ key: dashboard.month, name: dashboard.monthName, year: dashboard.month.slice(0, 4), current: true }] : []);
            const activeMonthIndex = availableMonths.findIndex(item => item.key === selectedMonth);
            const moveMonth = (offset) => {
                const next = availableMonths[activeMonthIndex + offset];
                if (next) loadDashboard(next.key);
            };

            const dayBackground = (day) => day.isHoliday
                ? "#D9F0F7"
                : (day.code === "S" ? "#DCEAF6" : (day.code === "D" ? "#E6F4D7" : "#FFFFFF"));
            const cellBackground = (day, row) => {
                const label = String(row.label || "").toLocaleUpperCase("es-CO");
                if (!day.isHoliday && !day.isWeekend && (label.includes("DISPO DÍA") || label.includes("DISPO NOCHE"))) return "#D9D9D9";
                return dayBackground(day);
            };
            const isNightAvailability = (value, row) => {
                if (value !== "2") return false;
                const label = String(row.label || "").toLocaleUpperCase("es-CO");
                const section = String(row.section || "").toLocaleUpperCase("es-CO");
                return label.includes("DISPO NOCHE") || ((section.includes("EXTENDIDO") || section.includes("DISPONIBLE")) && label === "DISPO");
            };

            return (
                <div className="space-y-4">
                <section className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
                    <div className="bg-keralty-blue px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4">
                        <div className="flex items-center min-w-0" style={{ minWidth: "180px" }}>
                            <span className="text-keralty-green mr-2 shrink-0"><IconLayout /></span>
                            <div className="min-w-0">
                                <h2 className="text-lg font-semibold text-white truncate">{offersMode?"OFERTAR SALAS":"Cuadro de Turnos"}</h2>
                                {dashboard && <p className="text-xs text-blue-100 truncate">{dashboard.monthName} {dashboard.month.slice(0, 4)} · revisión {dashboard.revision}</p>}
                            </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                            {dashboard && <button type="button" onClick={() => setIsCollapsed(value => !value)} aria-expanded={!isCollapsed} aria-controls="schedule-content" className="text-xs text-white font-semibold rounded-lg border border-white/30 px-3 py-2">{isCollapsed ? "Mostrar cuadro ▾" : "Ocultar cuadro ▴"}</button>}
                            <button type="button" onClick={onBack} className="text-sm text-white/90 hover:text-white font-medium shrink-0">Volver</button>
                        </div>
                    </div>

                    <div id="schedule-content" hidden={isCollapsed} className="p-2 sm:p-4 bg-slate-50">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 mb-3">
                            <label className="text-xs font-semibold text-slate-600">Mes
                                <span className="mt-1 flex items-stretch">
                                    <button type="button" aria-label="Mes anterior" onClick={() => moveMonth(-1)} disabled={activeMonthIndex <= 0 || isLoading} className="w-8 border border-r-0 border-slate-200 rounded-l-lg bg-white text-keralty-blue disabled:text-slate-300">‹</button>
                                    <select aria-label="Seleccionar mes" value={selectedMonth} onChange={event => loadDashboard(event.target.value)} disabled={!dashboard || isLoading} className="min-w-0 flex-1 px-2 py-2 bg-white border border-slate-200 text-xs text-slate-700">
                                        {availableMonths.map(item => <option key={item.key} value={item.key}>{item.name} {item.year}{item.current ? " · actual" : ""}</option>)}
                                    </select>
                                    <button type="button" aria-label="Mes siguiente" onClick={() => moveMonth(1)} disabled={activeMonthIndex < 0 || activeMonthIndex >= availableMonths.length - 1 || isLoading} className="w-8 border border-l-0 border-slate-200 rounded-r-lg bg-white text-keralty-blue disabled:text-slate-300">›</button>
                                </span>
                            </label>
                            <label className="text-xs font-semibold text-slate-600">Jornada
                                <select value={journey} onChange={event => setJourney(event.target.value)} className="mt-1 w-full px-2 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-700">
                                    <option value="TODAS">Todas</option>
                                    <option value="AM">Mañana</option>
                                    <option value="PM">Tarde</option>
                                    <option value="NOCHE">Noche</option>
                                    <option value="EXTENDIDO">Extendido</option>
                                    <option value="DISPONIBLE">Disponible</option>
                                    <option value="ESPECIALES">Grupos especiales</option>
                                </select>
                            </label>
                            <label className="text-xs font-semibold text-slate-600 lg:col-span-2">Buscar médico
                                <input type="search" value={doctorSearch} onChange={event => setDoctorSearch(event.target.value)} placeholder="Nombre o apellido" className="mt-1 w-full px-2 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-700 focus:ring-2 focus:ring-keralty-blue outline-none" />
                            </label>
                            <button type="button" onClick={() => loadDashboard(selectedMonth)} disabled={isLoading} className="self-end h-[34px] rounded-lg bg-white border border-slate-200 text-xs text-keralty-blue font-semibold hover:bg-blue-50 flex items-center justify-center disabled:opacity-60">
                                <IconRefresh size={17} className={isLoading ? "animate-spin mr-2" : "mr-2"} /> Actualizar
                            </button>
                        </div>

                        <div className="flex flex-wrap gap-x-4 gap-y-1.5 mb-3 text-[10px] sm:text-xs text-slate-600">
                            <label className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={hideWeekends} onChange={event => setHideWeekends(event.target.checked)} className="rounded text-keralty-blue" /> Ocultar fines de semana</label>
                            <label className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={hideWeekends} onChange={event => setHideWeekends(event.target.checked)} className="rounded text-keralty-blue" /> Ocultar semanas</label>
                            <label className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={specialOnly} onChange={event => setSpecialOnly(event.target.checked)} className="rounded text-keralty-blue" /> Solo grupos especiales</label>
                            <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm border-2 border-amber-500 bg-white"></span> Cambio desde TurnoSync</span>
                            <span className="inline-flex items-center gap-1.5"><span className="font-bold text-red-600">2</span> Disponibilidad noche</span>
                            <span className="inline-flex items-center gap-1.5"><span className="font-bold">X</span> = disponibilidad en el día</span>
                        </div>

                        {isLoading ? (
                            <div className="py-16 text-center text-slate-500"><div className="loading-dots mb-3"><span></span><span></span><span></span></div><p className="text-sm">Cargando cuadro mensual...</p></div>
                        ) : error ? (
                            <div className="py-12 text-center bg-white border border-red-100 rounded-xl"><p className="text-sm font-semibold text-red-600">{error}</p><button type="button" onClick={loadDashboard} className="mt-4 px-4 py-2 bg-keralty-blue text-white rounded-lg text-sm font-medium">Reintentar</button></div>
                        ) : (
                            <div className="bg-white border border-slate-300 rounded-lg overflow-hidden">
                                {/* Keep sticky table cells below the app header while the page scrolls. */}
                                <div className="overflow-auto overscroll-contain" style={{ isolation: "isolate", maxHeight: "68vh", overflow: "auto", overscrollBehavior: "contain" }} role="region" aria-label="Cuadro mensual de turnos" tabIndex="0">
                                    <table className="border-collapse text-[9px] sm:text-[10px] leading-none" style={{ minWidth: `${162 + visibleDays.length * 28}px` }}>
                                        <thead>
                                            <tr>
                                                <th className="border-b border-r border-black bg-slate-100 text-left px-1 py-1.5 text-keralty-blue" style={{ position: "sticky", top: 0, left: 0, zIndex: 60, minWidth: "104px", width: "104px" }}>Médico</th>
                                                <th className="border-b border-r border-black bg-slate-100 text-left px-1 py-1.5 text-keralty-blue" style={{ position: "sticky", top: 0, left: "104px", zIndex: 60, minWidth: "58px", width: "58px" }}>Turno</th>
                                                {visibleDays.map(day => <th key={day.date} className="border-b border-r border-black text-center font-bold py-0.5" style={{ position: "sticky", top: 0, zIndex: 40, background: dayBackground(day), minWidth: "28px", width: "28px" }}><span className="block text-[7px] text-slate-500">{day.code}</span><span className="text-[9px] text-slate-800">{day.day}</span></th>)}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {rowGroups.map(group => group.rows.map((row, rowIndex) => (
                                                <tr key={row.rowNumber} className="hover:bg-blue-50/50">
                                                    {rowIndex === 0 && <td rowSpan={group.rows.length} className="border-b border-r border-black bg-white px-1 py-1 align-middle" style={{ position: "sticky", left: 0, zIndex: 20, maxWidth: "104px" }}>
                                                        <span className="block font-semibold text-[8px] sm:text-[9px] text-slate-700 leading-[1.1] break-words">{formatDoctorFullName(group.doctor)}</span>
                                                        <span className="block mt-0.5 text-[6px] sm:text-[7px] uppercase tracking-tight text-slate-400">{group.section.replace("JORNADA ", "")}</span>
                                                    </td>}
                                                    <td className="border-b border-r border-black bg-white px-1 py-1 font-medium text-[7px] sm:text-[8px] text-slate-500 whitespace-normal" style={{ position: "sticky", left: "104px", zIndex: 20 }}>{row.label}</td>
                                                    {visibleDays.map(day => {
                                                        if ((row.coveredDays || []).includes(day.day)) return null;
                                                        const merged = (row.mergedDays || []).includes(day.day);
                                                        const value = row.values[day.day - 1] || "";
                                                        const manual = (row.manualDays || []).includes(day.day);
                                                        const red = isNightAvailability(value, row);
                                                        const choice=offersMode && dashboard.choices.find(c=>c.row===row.rowNumber && c.date===day.date);
                                                        const selected=choice && picked.some(p=>p.fingerprint===choice.fingerprint);
                                                        return <td key={day.date} rowSpan={merged ? 2 : 1} title={manual ? "Cambio realizado desde TurnoSync" : ""} className={`border-b border-r border-black text-center text-[9px] font-bold relative ${red ? "text-red-600" : "text-slate-800"} ${manual ? "ring-1 ring-inset ring-amber-500" : ""}`} style={{ background: cellBackground(day, row), height: "22px", minWidth: "28px" }}>{choice?<button type="button" aria-pressed={!!selected} aria-label={choice.date+" "+choice.journey+" sala "+value} className={selected?"w-full bg-keralty-blue text-white":"w-full underline"} onClick={()=>selectRoom(choice)}>{value}</button>:value}{manual && <span className="absolute right-0 top-0 w-1 h-1 rounded-full bg-amber-500" />}</td>;
                                                    })}
                                                </tr>
                                            )))}
                                            {visibleRows.length === 0 && <tr><td colSpan={visibleDays.length + 2} className="py-12 text-center text-slate-500">No hay filas que coincidan con los filtros.</td></tr>}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>
                </section>
                {offersMode ? dashboard && <section className="bg-white rounded-xl p-4 space-y-4">
                    <label className="block"><input type="checkbox" disabled={offerBusy} checked={dashboard.consent} onChange={e=>offerCommand({action:"setThirdPartyConsent",allowed:e.target.checked})}/> Autorizo recibir en mi WhatsApp avisos de cambios registrados en mi nombre o de mis ofertas aceptadas.</label>
                    {picked.length>0 && <div><p>Salas seleccionadas</p><ul>{picked.map(p=><li key={p.fingerprint}>{p.date} · {p.journey} · Sala {p.room} · {p.site}</li>)}</ul>
                    <button className="px-4 py-2 bg-keralty-blue text-white rounded" disabled={offerBusy} onClick={()=>offerCommand({action:"publishOffers",selections:picked})}>{picked.length===1?"OFERTAR SALA":"OFERTAR SALAS"}</button></div>}
                    {[true,false].map(mine=><section key={String(mine)}><h3 className="font-bold text-keralty-blue">{mine?"MIS SALAS OFERTADAS":"SALAS OFERTADAS POR EL EQUIPO"}</h3>
                        {(dashboard.offers || []).filter(o=>mine?o.mine:["Pendiente","Aceptada","En aceptación"].includes(o.state)).map((o,i,all)=><div key={o.id}>
                            {(!i||all[i-1].owner!==o.owner)&&<h4 className="font-bold mt-2">{o.owner}</h4>}
                            <article className={o.state==="Aceptada"?"rounded p-2 bg-slate-100":"p-2 border-b"}>{o.date} · {o.journey} · Sala {o.room} · {o.site}<br/>
                            {o.state}{o.acceptor?" · "+o.acceptor:""}{mine?" · Publicada "+new Date(o.created).toLocaleDateString("es-CO",{timeZone:"America/Bogota"}):""}
                            {o.canResume && !mine && <button disabled={offerBusy} className="block text-keralty-blue underline" onClick={()=>offerCommand({action:'acceptOffer',offerId:o.id,confirmed:true})}>REANUDAR ACEPTACIÓN</button>}
                            {o.state==="Pendiente" && (mine || !o.mine) && <button disabled={offerBusy} className="block text-keralty-blue underline" onClick={()=>offerCommand({action:mine?"cancelOffer":"previewOffer",offerId:o.id})}>{mine?"CANCELAR OFERTA":"ACEPTAR OFERTA"}</button>}</article></div>)}
                        {!(dashboard.offers || []).some(o=>mine?o.mine:["Pendiente","Aceptada","En aceptación"].includes(o.state))&&<p>Sin ofertas vigentes.</p>}</section>)}
                    {offerDecision && <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"><div className="bg-white p-5 rounded-lg max-w-sm">
                        <h3 className="font-bold">Aceptar oferta</h3>
                        <p>{offerDecision.offer.owner} ofrece Sala {offerDecision.offer.room} · {offerDecision.offer.site} · {offerDecision.offer.date} · {offerDecision.offer.journey}.</p>
                        <p>{dashboard.me} asumirá el turno. TurnoSync registrará el cambio y actualizará el cuadro.</p>
                        {offerDecision.conflict && <p role="alert">La aceptación deja libre {offerDecision.conflict.assignments.map(formatCollisionAssignment).join(", ")}. Verifica la cobertura en el programa quirúrgico.</p>}
                        <button disabled={offerBusy} className="block my-3 font-bold text-keralty-blue" onClick={()=>{const d=offerDecision,c=d.conflict;offerCommand(c?{action:"previewOffer",offerId:d.offer.id,expectedState:c.expectedState,roomFreeAuthorization:{confirmed:true,token:c.authorizationToken}}:{action:"acceptOffer",offerId:d.offer.id,expectedState:d.expectedState,roomFreeAuthorization:d.authorization,confirmed:true});}}>{offerDecision.conflict?"VERIFIQUÉ QUE LA SALA QUEDÓ LIBRE":"CONFIRMAR Y ACEPTAR"}</button>
                        <button disabled={offerBusy} onClick={()=>setOfferDecision(null)}>CANCELAR</button></div></div>}
                </section> : <section className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden" aria-label="Organización diaria">
                    <div className="px-4 sm:px-6 py-4 border-b border-slate-200"><h2 className="text-lg font-semibold text-keralty-blue">Organización para mañana</h2><p className="text-xs text-slate-500 mt-1">Prepara la organización diaria y revisa el protocolo de validación.</p></div>
                    <div className="p-4 sm:p-6"><TomorrowOrganization setToast={setToast} /></div>
                </section>}
                </div>
            );
        };

        const MultipleChangesForm = ({ doctorsList, isLoadingDoctors, changes, onAdd, onRemove, onRemoveLot, onClearAll, onSubmit, onValidate, onRestoreDraft, onDirtyChange, ownerEmail, ownerName, isSubmitting, motionEnabled, onBack, setToast, resetKey }) => {
            const createLot = () => ({ id: "lot-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7), doctor: "" });
            const initialLotRef = useRef(null);
            if (!initialLotRef.current) initialLotRef.current = createLot();

            const [lots, setLots] = useState([initialLotRef.current]);
            const [activeLotId, setActiveLotId] = useState(initialLotRef.current.id);
            const [draft, setDraft] = useState({ date: "", type: "", room: "" });
            const [showCalendarWarning, setShowCalendarWarning] = useState(false);
            const [confirmation, setConfirmation] = useState(null);
            const [highlightDoctor, setHighlightDoctor] = useState(false);
            const [draftRevision, setDraftRevision] = useState(0);
            const [isLoadingDraft, setIsLoadingDraft] = useState(true);
            const [isSavingDraft, setIsSavingDraft] = useState(false);
            const [isDeletingDraft, setIsDeletingDraft] = useState(false);
            const [editingLotId, setEditingLotId] = useState(null);
            const [isFormCollapsed, setIsFormCollapsed] = useState(false);
            const [draftSavedPulse, setDraftSavedPulse] = useState(false);
            const [conflictMessage, setConflictMessage] = useState("");
            const [transferPulse, setTransferPulse] = useState(0);
            const [isValidatingDashboard, setIsValidatingDashboard] = useState(false);
            const [fieldErrors, setFieldErrors] = useState({});
            const [validationCycle, setValidationCycle] = useState(0);
            const formTopRef = useRef(null);
            const formPanelRef = useRef(null);
            const doctorSelectRef = useRef(null);
            const savedSnapshotRef = useRef("");
            const hydrationCompleteRef = useRef(false);
            const previousResetKeyRef = useRef(resetKey);
            const activeLot = lots.find(lot => lot.id === activeLotId) || null;
            const isEditingCurrentLot = Boolean(activeLot && editingLotId === activeLot.id);
            const activeChanges = changes.filter(change => change.lotId === activeLotId);
            const sameDoctorChanges = changes.filter(change => activeLot && change.person === activeLot.doctor);
            const isRoomNotRequired = isRoomNotRequiredForType(draft.type);
            const allowedDays = getAllowedDayTypes(draft.type);
            const draftDayType = getDayType(draft.date);
            const scheduleConflict = activeLot ? findScheduleConflict({
                person: activeLot.doctor,
                date: draft.date,
                type: draft.type, room: draft.room
            }, sameDoctorChanges) : null;
            const globalRoomCollision = activeLot && activeLot.doctor && draft.date && draft.type && draft.room && !isRoomNotRequired
                ? changes.find(change => (
                    change.person === activeLot.doctor &&
                    change.date === draft.date &&
                    change.type === draft.type &&
                    change.room === draft.room
                ))
                : null;
            const draftRoomRestriction = !isRoomNotRequired && draft.date && draft.room
                ? getRoomRestriction(draft.room, draft.date, activeLot ? activeLot.doctor : "", doctorsList)
                : "";
            const hasDraftData = changes.length > 0 || lots.some(lot => lot.doctor) || Boolean(draft.date || draft.type || draft.room);
            const isDraftReady = Boolean(
                activeLot && activeLot.doctor &&
                draft.type &&
                draft.date &&
                (isRoomNotRequired || draft.room) &&
                allowedDays.includes(draftDayType) &&
                !draftRoomRestriction &&
                (isRoomNotRequired || isRoomAvailableOnDate(draft.room, draft.date)) &&
                !scheduleConflict &&
                !globalRoomCollision
            );
            const hasInProgressChange = Boolean(draft.type || draft.date || draft.room);
            const groupsAreComplete = changes.length > 0 && lots.every(lot => (
                Boolean(lot.doctor) && changes.some(change => change.lotId === lot.id)
            ));
            const isMultipleComplete = groupsAreComplete && (!hasInProgressChange || isDraftReady);
            const currentSnapshot = JSON.stringify({ lots, activeLotId, draft, changes });
            const hasUnsavedData = hasDraftData && currentSnapshot !== savedSnapshotRef.current;
            const isDraftSaved = Boolean(savedSnapshotRef.current) && !hasUnsavedData && changes.length > 0;
            const getGroupSignature = (lot, sourceChanges) => JSON.stringify({
                doctor: lot.doctor,
                changes: sourceChanges
                    .filter(change => change.lotId === lot.id)
                    .map(change => ({ person: change.person, date: change.date, type: change.type, room: change.room }))
                    .sort((first, second) => (first.date + first.type + first.room).localeCompare(second.date + second.type + second.room))
            });
            const isGroupSaved = (lot) => {
                if (!savedSnapshotRef.current) return false;
                try {
                    const saved = JSON.parse(savedSnapshotRef.current);
                    const savedLot = (saved.lots || []).find(item => item.id === lot.id);
                    return Boolean(savedLot) && getGroupSignature(lot, changes) === getGroupSignature(savedLot, saved.changes || []);
                } catch (error) {
                    return false;
                }
            };
            const AnimatePresence = motionEnabled && window.Motion ? window.Motion.AnimatePresence : null;

            useEffect(() => {
                let isActive = true;
                hydrationCompleteRef.current = false;
                setIsLoadingDraft(true);

                const restoreDraft = async () => {
                    if (!ownerEmail) return;
                    try {
                        const result = await backendGet({ action: "getDraft", email: ownerEmail });
                        let restored = result.status === "success" ? result.data : null;

                        // Migra una única vez los borradores creados por la versión anterior.
                        if (!restored) {
                            const legacyKey = getMultipleDraftStorageKey({ email: ownerEmail });
                            const legacyValue = window.localStorage.getItem(legacyKey);
                            if (legacyValue) {
                                restored = JSON.parse(legacyValue);
                                const migrationResult = await backendPost({
                                    action: "saveDraft",
                                    email: ownerEmail,
                                    userName: ownerName || "",
                                    draft: restored
                                });
                                if (migrationResult.status === "success") window.localStorage.removeItem(legacyKey);
                            }
                        }

                        if (!isActive || !restored) return;
                        const today = getBogotaTodayString();
                        const originalChanges = Array.isArray(restored.changes) ? restored.changes : [];
                        const restoredChanges = originalChanges.filter(change => change.date && change.date >= today);
                        const removedPastChanges = originalChanges.length - restoredChanges.length;
                        let restoredLots = Array.isArray(restored.lots) && restored.lots.length > 0 ? restored.lots : [createLot()];
                        restoredLots = restoredLots.filter(lot => restoredChanges.some(change => change.lotId === lot.id));
                        if (restoredLots.length === 0) restoredLots = [createLot()];
                        const rawDraft = restored.draft && typeof restored.draft === "object" ? restored.draft : { date: "", type: "", room: "" };
                        const restoredDraft = rawDraft.date && rawDraft.date < today ? { date: "", type: rawDraft.type || "", room: "" } : rawDraft;
                        const restoredActiveLotId = restoredLots.some(lot => lot.id === restored.activeLotId) ? restored.activeLotId : restoredLots[0].id;
                        const normalized = { lots: restoredLots, activeLotId: restoredActiveLotId, draft: restoredDraft, changes: restoredChanges };

                        if (removedPastChanges > 0) {
                            if (restoredChanges.length === 0) {
                                await backendPost({ action: "deleteDraft", email: ownerEmail });
                                restored = null;
                            } else {
                                await backendPost({ action: "saveDraft", email: ownerEmail, userName: ownerName || "", draft: normalized });
                            }
                        }
                        if (!restored) {
                            savedSnapshotRef.current = "";
                            setToast({ message: "Se eliminaron del borrador los turnos cuya fecha ya pasó.", type: "warning" });
                            return;
                        }

                        savedSnapshotRef.current = JSON.stringify(normalized);
                        setLots(restoredLots);
                        setActiveLotId(restoredActiveLotId);
                        setEditingLotId(null);
                        setIsFormCollapsed(false);
                        setDraft(restoredDraft);
                        onRestoreDraft(restoredChanges);
                        setToast({
                            message: removedPastChanges > 0 ? "Se restauró el borrador y se eliminaron las fechas pasadas." : "Tu borrador de cambios múltiples fue restaurado.",
                            type: removedPastChanges > 0 ? "warning" : "success"
                        });
                    } catch (error) {
                        if (isActive) setToast({ message: "No fue posible cargar el borrador guardado.", type: "warning" });
                    } finally {
                        if (isActive) {
                            hydrationCompleteRef.current = true;
                            setIsLoadingDraft(false);
                            setDraftRevision(current => current + 1);
                        }
                    }
                };

                restoreDraft();
                return () => { isActive = false; };
            }, [ownerEmail]);

            useEffect(() => {
                if (previousResetKeyRef.current === resetKey) return;
                previousResetKeyRef.current = resetKey;
                const nextLot = createLot();
                setLots([nextLot]);
                setActiveLotId(nextLot.id);
                setEditingLotId(null);
                setIsFormCollapsed(false);
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConfirmation(null);
                savedSnapshotRef.current = "";
                onDirtyChange(false);
            }, [resetKey]);

            useEffect(() => {
                if (hydrationCompleteRef.current) onDirtyChange(hasUnsavedData);
            }, [hasUnsavedData, currentSnapshot, draftRevision]);

            useEffect(() => () => onDirtyChange(false), []);

            useEffect(() => {
                if (isRoomNotRequired && draft.room) setDraft(current => ({ ...current, room: "" }));
            }, [isRoomNotRequired, draft.room]);

            const updateDoctor = (name) => {
                const duplicateLot = name && lots.find(lot => lot.id !== activeLotId && lot.doctor === name);
                if (duplicateLot) {
                    setToast({
                        message: "Ya existe un grupo con este médico. Para agregar más cambios a este médico, toca su grupo en la lista de abajo y edítalo.",
                        type: "warning"
                    });
                    return;
                }
                setLots(current => current.map(lot => lot.id === activeLotId ? { ...lot, doctor: name } : lot));
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConflictMessage("");
                setFieldErrors({});
            };

            const selectLot = (lotId) => {
                setActiveLotId(lotId);
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConflictMessage("");
                setFieldErrors({});
            };

            const editLot = (lotId) => {
                selectLot(lotId);
                setEditingLotId(lotId);
                setIsFormCollapsed(false);
                window.setTimeout(() => {
                    if (formPanelRef.current) formPanelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
                }, 50);
            };

            const openForm = () => {
                const nextLot = createLot();
                setLots(current => [nextLot, ...current]);
                setActiveLotId(nextLot.id);
                setEditingLotId(null);
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConflictMessage("");
                setFieldErrors({});
                setIsFormCollapsed(false);
                setHighlightDoctor(true);
                window.setTimeout(() => {
                    if (formPanelRef.current) formPanelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
                    window.setTimeout(() => {
                        if (doctorSelectRef.current) doctorSelectRef.current.focus({ preventScroll: true });
                    }, 250);
                }, 50);
                window.setTimeout(() => setHighlightDoctor(false), 1800);
            };

            const leaveEditMode = () => {
                const closingLotId = activeLotId;
                const closingLotHasChanges = Boolean(closingLotId && changes.some(change => change.lotId === closingLotId));
                if (!closingLotHasChanges && closingLotId) {
                    setLots(current => current.filter(lot => lot.id !== closingLotId));
                }
                setActiveLotId(null);
                setEditingLotId(null);
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConflictMessage("");
                setFieldErrors({});
                setIsFormCollapsed(true);
                window.setTimeout(() => {
                    if (formPanelRef.current) formPanelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
                }, 50);
            };

            const showMultipleErrors = () => {
                const errors = getMultipleFieldErrors(activeLot, draft);
                setFieldErrors(errors);
                setValidationCycle(current => current + 1);
                if (Object.keys(errors).length > 0) {
                    setShowCalendarWarning(Boolean(errors.type));
                    setToast({ message: "Completa todos los campos obligatorios.", type: "error" });
                    scrollToFirstValidationError(formPanelRef.current);
                    return false;
                }
                return true;
            };

            const addChange = () => {
                if (!showMultipleErrors()) return;
                if (!allowedDays.includes(draftDayType)) {
                    setToast({ message: "La jornada seleccionada no está disponible para esta fecha.", type: "error" });
                    return;
                }
                const roomRestriction = !isRoomNotRequired ? getRoomRestriction(draft.room, draft.date, activeLot.doctor, doctorsList) : "";
                if (roomRestriction || (!isRoomNotRequired && !isRoomAvailableOnDate(draft.room, draft.date))) {
                    setToast({ message: roomRestriction || "La sala no está disponible para la fecha seleccionada.", type: "error" });
                    return;
                }
                if (globalRoomCollision) {
                    const message = "Este médico ya tiene un cambio con la misma sala, fecha y jornada en el borrador.";
                    setConflictMessage(message);
                    setToast({ message, type: "error" });
                    return;
                }
                if (scheduleConflict) {
                    const message = "Error: Existe conflicto de cruce de horarios. Ya has agregado el turno de " + formatShiftLabel(scheduleConflict.type) + " para esta fecha.";
                    setConflictMessage(message);
                    setToast({ message, type: "error" });
                    return;
                }

                onAdd({
                    id: Date.now().toString() + "-" + Math.random().toString(36).slice(2, 6),
                    lotId: activeLot.id,
                    person: activeLot.doctor,
                    date: draft.date,
                    type: draft.type,
                    room: isRoomNotRequired ? "N/A" : draft.room
                });
                setDraft(current => ({ date: "", type: current.type, room: "" }));
                setShowCalendarWarning(false);
                setConflictMessage("");
                setFieldErrors({});
                setTransferPulse(current => current + 1);
            };

            const addNewLot = () => {
                if (!activeLot) {
                    openForm();
                    return;
                }
                if (!activeLot.doctor || activeChanges.length === 0) {
                    const nextErrors = getMultipleFieldErrors(activeLot, draft);
                    if (activeLot && activeLot.doctor && Object.keys(nextErrors).length === 0) {
                        nextErrors.collection = "Debes agregar este cambio al grupo antes de crear uno nuevo";
                    }
                    setFieldErrors(nextErrors);
                    setValidationCycle(current => current + 1);
                    setToast({ message: "Agrega al menos un cambio al grupo actual antes de crear otro.", type: "warning" });
                    scrollToFirstValidationError(formPanelRef.current);
                    return;
                }
                const nextLot = createLot();
                setLots(current => [nextLot, ...current]);
                setActiveLotId(nextLot.id);
                setEditingLotId(null);
                setIsFormCollapsed(false);
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConflictMessage("");

                if (window.matchMedia && window.matchMedia("(max-width: 767px)").matches) {
                    setHighlightDoctor(true);
                    window.setTimeout(() => {
                        if (formPanelRef.current) formPanelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
                        window.setTimeout(() => {
                            if (doctorSelectRef.current) doctorSelectRef.current.focus({ preventScroll: true });
                        }, 350);
                    }, 50);
                    window.setTimeout(() => setHighlightDoctor(false), 2200);
                }
            };

            const validateMultipleCollection = () => {
                const incompleteLot = lots.find(lot => !lot.doctor || !changes.some(change => change.lotId === lot.id));
                if (incompleteLot) {
                    setActiveLotId(incompleteLot.id);
                    const incompleteDraft = incompleteLot.id === activeLotId ? draft : { date: "", type: "", room: "" };
                    const nextErrors = getMultipleFieldErrors(incompleteLot, incompleteDraft);
                    if (incompleteLot.doctor && Object.keys(nextErrors).length === 0) {
                        nextErrors.collection = "Debes agregar este cambio al grupo antes de guardar o enviar";
                    }
                    setFieldErrors(nextErrors);
                    setValidationCycle(current => current + 1);
                    setToast({ message: "Cada grupo debe tener un médico y al menos un cambio completo.", type: "error" });
                    scrollToFirstValidationError(formPanelRef.current);
                    return false;
                }
                if (hasInProgressChange && !showMultipleErrors()) return false;
                setFieldErrors({});
                return true;
            };

            const saveDraft = async () => {
                if (!ownerEmail || isSavingDraft) return false;
                if (!validateMultipleCollection()) return false;
                const payload = { lots, activeLotId, draft, changes };
                const serialized = JSON.stringify(payload);
                setIsSavingDraft(true);
                setDraftSavedPulse(false);
                try {
                    const result = await backendPost({
                        action: "saveDraft",
                        email: ownerEmail,
                        userName: ownerName || "",
                        draft: payload
                    });
                    if (result.status !== "success") throw new Error(result.message || "No se pudo guardar");
                    savedSnapshotRef.current = serialized;
                    setDraftRevision(current => current + 1);
                    onDirtyChange(false);
                    setDraftSavedPulse(true);
                    window.setTimeout(() => setDraftSavedPulse(false), 1200);
                    setToast({ message: "Se guardó sin enviar correctamente", type: "success" });
                    return true;
                } catch (error) {
                    setToast({ message: "No se pudo guardar el borrador. Inténtalo nuevamente.", type: "error" });
                    return false;
                } finally {
                    setIsSavingDraft(false);
                }
            };

            const saveDraftAndLeave = async () => {
                const saved = await saveDraft();
                if (saved) resetAndLeave();
            };

            const submitAll = async () => {
                if (!validateMultipleCollection()) return;
                setIsValidatingDashboard(true);
                try {
                    await onValidate(changes);
                    const completedGroups = lots.filter(lot => changes.some(change => change.lotId === lot.id)).length;
                    setConfirmation({ type: "send", groups: completedGroups, changes: changes.length });
                } catch (error) {
                    setToast({ message: error.message || "El cuadro de turnos rechazo uno de los cambios.", type: "error" });
                } finally {
                    setIsValidatingDashboard(false);
                }
            };

            const removeLot = (lotId) => {
                onRemoveLot(lotId);
                if (editingLotId === lotId) setEditingLotId(null);
                if (lots.length === 1) {
                    const nextLot = createLot();
                    setLots([nextLot]);
                    setActiveLotId(nextLot.id);
                    setDraft({ date: "", type: "", room: "" });
                    setShowCalendarWarning(false);
                    setConflictMessage("");
                    return;
                }
                const remainingLots = lots.filter(lot => lot.id !== lotId);
                setLots(remainingLots);
                if (activeLotId === lotId) {
                    setActiveLotId(remainingLots[0].id);
                    setDraft({ date: "", type: "", room: "" });
                    setShowCalendarWarning(false);
                    setConflictMessage("");
                }
            };

            const resetAndLeave = () => {
                const nextLot = createLot();
                setLots([nextLot]);
                setActiveLotId(nextLot.id);
                setEditingLotId(null);
                setIsFormCollapsed(false);
                setDraft({ date: "", type: "", room: "" });
                setShowCalendarWarning(false);
                setConflictMessage("");
                setConfirmation(null);
                onBack();
            };

            const deleteAllDraft = async () => {
                if (isDeletingDraft) return;
                setIsDeletingDraft(true);
                try {
                    if (ownerEmail) {
                        const result = await backendPost({ action: "deleteDraft", email: ownerEmail });
                        if (result.status && result.status !== "success") throw new Error(result.message || "No se pudo borrar");
                    }
                    onClearAll();
                    const nextLot = createLot();
                    setLots([nextLot]);
                    setActiveLotId(nextLot.id);
                    setEditingLotId(null);
                    setIsFormCollapsed(false);
                    setDraft({ date: "", type: "", room: "" });
                    setShowCalendarWarning(false);
                    setConflictMessage("");
                    setFieldErrors({});
                    savedSnapshotRef.current = "";
                    window.localStorage.removeItem(getMultipleDraftStorageKey({ email: ownerEmail }));
                    onDirtyChange(false);
                    setConfirmation(null);
                    setToast({ message: "Borrador eliminado correctamente.", type: "success" });
                } catch (error) {
                    setToast({ message: "No se pudo borrar el borrador. Inténtalo nuevamente.", type: "error" });
                } finally {
                    setIsDeletingDraft(false);
                }
            };

            const requestBack = () => {
                if (hasUnsavedData) {
                    setConfirmation({ type: "back" });
                    return;
                }
                resetAndLeave();
            };

            const confirmPendingAction = () => {
                if (!confirmation) return;
                if (confirmation.type === "delete") {
                    removeLot(confirmation.lotId);
                    setConfirmation(null);
                    return;
                }
                if (confirmation.type === "send") {
                    setConfirmation(null);
                    onSubmit();
                    return;
                }
                if (confirmation.type === "deleteAll") {
                    deleteAllDraft();
                    return;
                }
                resetAndLeave();
            };

            if (isLoadingDraft) {
                return (
                    <section ref={formTopRef} className="multiple-changes-view bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
                        <div className="bg-keralty-blue px-6 py-4 flex items-center justify-between">
                            <div className="flex items-center"><span className="text-keralty-green mr-2"><IconCalendar /></span><h2 className="text-lg font-semibold text-white">Cambios Múltiples</h2></div>
                            <button type="button" onClick={onBack} className="text-sm text-white/90 hover:text-white font-medium">Volver</button>
                        </div>
                        <div className="p-10 text-center text-slate-600">
                            <div className="loading-dots mb-3"><span></span><span></span><span></span></div>
                            <p className="text-sm">Cargando tu borrador...</p>
                        </div>
                    </section>
                );
            }

            return (
                <section ref={formTopRef} className="multiple-changes-view">
                    <div className="bg-keralty-blue px-6 py-4 flex items-center justify-between rounded-lg shadow-sm">
                        <div className="flex items-center"><span className="text-keralty-green mr-2"><IconCalendar /></span><h2 className="text-lg font-semibold text-white">Cambios Múltiples</h2></div>
                        <button type="button" onClick={requestBack} className="text-sm text-white/90 hover:text-white font-medium">Volver</button>
                    </div>

                    <div className="mt-5 space-y-5">
                        <div ref={formPanelRef} className="multiple-panel p-5 relative scroll-mt-24">
                            <div className="mb-5 flex items-center justify-between gap-3">
                                <div className="multiple-panel-title">
                                    <span className="w-8 h-8 rounded-lg bg-green-50 text-keralty-green flex items-center justify-center"><IconPlus size={17} /></span>
                                    <h3>Configurar cambio</h3>
                                </div>
                                <button type="button" onClick={isFormCollapsed ? openForm : leaveEditMode} className={`button-press inline-flex items-center justify-center px-3 py-2 rounded-lg text-xs font-semibold border ${isFormCollapsed ? "bg-blue-50 text-keralty-blue border-blue-100 hover:bg-blue-100" : "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200"}`}>
                                    {isFormCollapsed ? "Abrir formulario" : "Cerrar formulario"}
                                </button>
                            </div>

                            {!isFormCollapsed && (
                                <>
                            <div className="space-y-6">
                                <div key={"multiple-person-" + validationCycle} data-validation-error={fieldErrors.person ? "true" : undefined} className={`max-w-xl rounded-lg ${fieldErrors.person ? "field-error-shake" : ""}`}>
                                    <label className="text-sm font-medium text-slate-700 block mb-2">1. Médico asignado para este grupo</label>
                                    <div className="relative">
                                        <select ref={doctorSelectRef} value={activeLot ? activeLot.doctor : ""} onChange={(event) => updateDoctor(event.target.value)} disabled={activeChanges.length > 0} className={`w-full pl-3 pr-10 py-2.5 bg-white border rounded-lg focus:ring-2 focus:ring-keralty-blue appearance-none text-slate-700 disabled:bg-slate-100 disabled:text-slate-500 transition-shadow ${highlightDoctor ? "border-blue-400 ring-4 ring-blue-200" : "border-slate-200"} ${fieldErrors.person ? "field-error" : ""}`}>
                                            <option value="">{isLoadingDoctors ? "Cargando médicos..." : "Selecciona un médico..."}</option>
                                            <DoctorOptions doctorsList={doctorsList} />
                                        </select>
                                        <span className="absolute right-3 top-3 text-slate-400 pointer-events-none"><IconChevronDown /></span>
                                    </div>
                                    {fieldErrors.person && <p className="mt-2 text-xs font-semibold text-red-600">{fieldErrors.person}</p>}
                                    {activeChanges.length > 0 && <p className="mt-2 text-xs text-slate-500">El médico queda fijado mientras existan cambios en este grupo.</p>}
                                </div>

                                <div key={"multiple-type-" + validationCycle} data-validation-error={fieldErrors.type ? "true" : undefined} className={`max-w-xl border-t border-slate-200 pt-5 ${fieldErrors.type ? "field-error-shake" : ""}`}>
                                    <label className="text-sm font-medium text-slate-700 block mb-2">2. Tipo de Jornada</label>
                                    <div className="relative">
                                        <select value={draft.type} onChange={(event) => {
                                            setDraft({ date: "", type: event.target.value, room: "" });
                                            setShowCalendarWarning(false);
                                            setConflictMessage("");
                                            setFieldErrors(current => ({ ...current, type: undefined, date: undefined, room: undefined, collection: undefined }));
                                        }} disabled={!activeLot || !activeLot.doctor} className={`w-full pl-3 pr-10 py-2.5 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue appearance-none text-slate-700 disabled:bg-slate-100 disabled:text-slate-400 ${fieldErrors.type ? "field-error" : ""}`}>
                                            <option value="">{activeLot && activeLot.doctor ? "Selecciona jornada..." : "Selecciona primero el médico"}</option>
                                            {Object.entries(SHIFT_TYPES).map(([category, types]) => <optgroup key={category} label={category}>{types.map(type => <option key={type} value={category + " - " + type}>{type}</option>)}</optgroup>)}
                                        </select>
                                        <span className="absolute right-3 top-3 text-slate-400 pointer-events-none"><IconChevronDown /></span>
                                    </div>
                                    {fieldErrors.type && <p className="mt-2 text-xs font-semibold text-red-600">{fieldErrors.type}</p>}
                                </div>

                                <div className="border-t border-slate-200 pt-5">
                                    <p className="text-sm font-medium text-slate-700 mb-4">3. Fecha y sala para este cambio</p>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
                                        <div key={"multiple-date-" + validationCycle} data-validation-error={fieldErrors.date ? "true" : undefined} className={`space-y-2 rounded-lg ${fieldErrors.date ? "field-error-shake" : ""}`}>
                                            <label className="text-sm font-medium text-slate-600 flex items-center"><span className="text-slate-400 mr-1"><IconCalendar /></span> Fecha</label>
                                            <div className={fieldErrors.date ? "rounded-lg field-error" : ""}>
                                                {draft.type ? (
                                                    <CustomCalendar value={draft.date} onChange={(date) => {
                                                        setDraft(current => ({ ...current, date, room: "" }));
                                                        setConflictMessage("");
                                                        setFieldErrors(current => ({ ...current, date: undefined, room: undefined, collection: undefined }));
                                                    }} allowedTypes={allowedDays} />
                                                ) : (
                                                    <button type="button" onClick={() => setShowCalendarWarning(true)} className="button-press w-full px-3 py-2.5 bg-slate-100 border border-slate-200 rounded-lg flex justify-between items-center text-left text-slate-400">
                                                        <span>Seleccionar fecha...</span>
                                                        <IconCalendar size={18} />
                                                    </button>
                                                )}
                                            </div>
                                            {fieldErrors.date && <p className="text-xs font-semibold text-red-600">{fieldErrors.date}</p>}
                                            {showCalendarWarning && !draft.type && !fieldErrors.type && <p className="text-sm font-semibold text-red-600">Selecciona primero el tipo de jornada</p>}
                                        </div>

                                        <div key={"multiple-room-" + validationCycle} data-validation-error={fieldErrors.room ? "true" : undefined} className={`space-y-2 rounded-lg ${fieldErrors.room ? "field-error-shake" : ""}`}>
                                            <label className="text-sm font-medium text-slate-600 flex items-center"><span className="text-slate-400 mr-1"><IconLayout /></span> Sala</label>
                                            <div className="relative">
                                                <select value={draft.room} onChange={(event) => {
                                                    setDraft(current => ({ ...current, room: event.target.value }));
                                                    setConflictMessage("");
                                                    setFieldErrors(current => ({ ...current, room: undefined, collection: undefined }));
                                                }} disabled={isRoomNotRequired || !draft.date} className={`w-full pl-3 pr-10 py-2.5 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue appearance-none text-slate-700 disabled:bg-slate-100 disabled:text-slate-400 ${fieldErrors.room ? "field-error" : ""}`}>
                                                    <option value="">{isRoomNotRequired ? "No aplica" : (draft.date ? "Selecciona sala..." : "Selecciona primero la fecha")}</option>
                                                    {Object.entries(ROOMS_GROUPED).map(([groupName, rooms]) => (
                                                        <optgroup key={groupName} label={groupName}>
                                                            {rooms.map(room => {
                                                                const reason = getRoomRestriction(room, draft.date, activeLot ? activeLot.doctor : "", doctorsList);
                                                                return <option key={room} value={room} disabled={Boolean(reason)}>{room}{reason ? " (" + reason + ")" : ""}</option>;
                                                            })}
                                                        </optgroup>
                                                    ))}
                                                </select>
                                                <span className="absolute right-3 top-3 text-slate-400 pointer-events-none"><IconChevronDown /></span>
                                            </div>
                                            {fieldErrors.room && <p className="text-xs font-semibold text-red-600">{fieldErrors.room}</p>}
                                        </div>
                                    </div>

                                    <div data-validation-error={fieldErrors.collection ? "true" : undefined} className={`mt-5 flex flex-col sm:flex-row sm:items-center sm:justify-end gap-2 rounded-lg ${fieldErrors.collection ? "field-error-shake" : ""}`}>
                                        {activeLot && activeLot.doctor && (
                                            <button type="button" onClick={leaveEditMode} className="button-press inline-flex items-center justify-center px-4 py-2.5 rounded-lg font-medium bg-amber-100 text-amber-800 border border-amber-300 hover:bg-amber-200">
                                                Dejar de editar
                                            </button>
                                        )}
                                        <button type="button" onClick={addChange} className={`button-press inline-flex items-center justify-center px-4 py-2.5 rounded-lg font-medium text-keralty-blue border transition-colors ${isDraftReady ? "bg-blue-100 border-blue-300 hover:bg-blue-200" : "bg-white border-keralty-blue hover:bg-blue-50"}`}>
                                            <span className="mr-2"><IconPlus size={18} /></span> Agregar Cambio al grupo de {formatDoctorFirstName(activeLot ? activeLot.doctor : "")}
                                        </button>
                                        {fieldErrors.collection && <p className="text-sm font-bold text-red-600 text-right">{fieldErrors.collection}</p>}
                                        {conflictMessage && <p role="alert" className="text-sm font-bold text-red-600 text-right">{conflictMessage}</p>}
                                    </div>
                                </div>
                            </div>

                            {transferPulse > 0 && (
                                <span key={transferPulse} className="transfer-indicator" aria-hidden="true"><IconChevronDown size={20} /></span>
                            )}
                                </>
                            )}
                        </div>

                        <div className="multiple-panel p-5">
                            <div className="mb-5">
                                <div className="multiple-panel-title">
                                    <span className="w-8 h-8 rounded-lg bg-blue-50 text-keralty-blue flex items-center justify-center"><IconFileText size={17} /></span>
                                    <h3>Verifica tu Borrador de cambios</h3>
                                </div>
                                <p className={`mt-3 text-sm font-semibold ${isDraftSaved ? "text-emerald-600" : "text-red-600"}`}>
                                    {isDraftSaved ? "Borrador guardado" : "Borrador sin guardar"}
                                </p>
                                <p className="mt-1 text-xs text-slate-500">Toca un grupo para editarlo</p>
                                <p className="mt-2 text-sm text-slate-500">{lots.filter(lot => changes.some(change => change.lotId === lot.id)).length} grupo(s) · {changes.length} cambio(s)</p>
                            </div>

                            {changes.length === 0 ? (
                                <div className="border border-dashed border-slate-300 rounded-lg p-5 text-sm text-slate-500 text-center bg-slate-50">Agrega los cambios que deseas enviar para el médico seleccionado.</div>
                            ) : (
                                <div className="space-y-4">
                                    {lots.map((lot, lotIndex) => {
                                        const lotChanges = changes.filter(change => change.lotId === lot.id).sort((first, second) => first.date.localeCompare(second.date));
                                        if (lotChanges.length === 0) return null;
                                        return (
                                            <div key={lot.id} className={`bg-white border rounded-lg overflow-hidden transition-all ${editingLotId === lot.id ? "border-keralty-green ring-4 ring-green-100 shadow-lg" : (lot.id === activeLotId ? "border-keralty-blue shadow-sm" : "border-slate-200")}`}>
                                                <div role="button" tabIndex="0" onClick={() => editLot(lot.id)} onKeyDown={(event) => {
                                                    if (event.key === "Enter" || event.key === " ") {
                                                        event.preventDefault();
                                                        editLot(lot.id);
                                                    }
                                                }} className="px-4 py-3 bg-keralty-blue border-b border-blue-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 cursor-pointer">
                                                    <div>
                                                        <p className="text-xs font-bold uppercase text-white/70">Grupo {lotIndex + 1}</p>
                                                        <p className="text-sm font-semibold text-white">{formatDoctorFullName(lot.doctor)}</p>
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <button type="button" onClick={(event) => { event.stopPropagation(); editingLotId === lot.id ? leaveEditMode() : editLot(lot.id); }} className={`button-press inline-flex items-center justify-center px-3 py-2 rounded-lg text-xs font-semibold shadow-sm ${editingLotId === lot.id ? "bg-amber-100 text-amber-800 hover:bg-amber-200" : "bg-white text-keralty-blue hover:bg-blue-50"}`}>
                                                            <IconFileText size={15} className="mr-1.5" /> {editingLotId === lot.id ? "Dejar de editar" : "Editar grupo"}
                                                        </button>
                                                        <button type="button" onClick={(event) => { event.stopPropagation(); setConfirmation({ type: "delete", lotId: lot.id }); }} className="button-press inline-flex items-center justify-center px-3 py-2 rounded-lg bg-red-50 text-red-600 text-xs font-semibold shadow-sm hover:bg-red-100">
                                                            <IconTrash size={15} className="mr-1.5" /> Eliminar
                                                        </button>
                                                    </div>
                                                </div>
                                                <div className="divide-y divide-slate-100">
                                                    {AnimatePresence ? <AnimatePresence initial={false}>{lotChanges.map(change => (
                                                        <MotionView key={change.id} enabled={motionEnabled} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -8 }} transition={{ duration: 0.2 }} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                                                            <p className="text-sm text-slate-700"><strong>{change.date}</strong><span className="text-slate-400 mx-2">-</span>{change.room}<span className="text-slate-400 mx-2">-</span>{formatShiftLabel(change.type)}</p>
                                                            <button type="button" onClick={() => onRemove(change.id)} className="button-press text-sm text-red-600 hover:text-red-700 font-medium inline-flex items-center"><IconTrash size={16} className="mr-1" /> Eliminar cambio</button>
                                                        </MotionView>
                                                    ))}</AnimatePresence> : lotChanges.map(change => (
                                                        <div key={change.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                                                            <p className="text-sm text-slate-700"><strong>{change.date}</strong><span className="text-slate-400 mx-2">-</span>{change.room}<span className="text-slate-400 mx-2">-</span>{formatShiftLabel(change.type)}</p>
                                                            <button type="button" onClick={() => onRemove(change.id)} className="button-press text-sm text-red-600 hover:text-red-700 font-medium inline-flex items-center"><IconTrash size={16} className="mr-1" /> Eliminar cambio</button>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            <div className="mt-5 pt-5 border-t border-slate-200 w-full sm:max-w-lg">
                                <button type="button" onClick={addNewLot} className="button-press w-full inline-flex items-center justify-center px-4 py-2.5 rounded-lg font-medium text-keralty-blue bg-white border border-keralty-blue hover:bg-blue-50">
                                    <span className="mr-2"><IconPlus size={18} /></span> Agregar nuevo grupo
                                </button>
                                <button type="button" onClick={saveDraft} disabled={isSavingDraft} aria-disabled={!isMultipleComplete} className={`draft-save-button button-press mt-3 w-full inline-flex items-center justify-center px-5 py-2.5 rounded-lg font-medium border ${isMultipleComplete ? "bg-white text-keralty-blue border-keralty-blue hover:bg-blue-50" : "save-incomplete border-slate-400"} ${draftSavedPulse ? "draft-save-button-success" : ""}`}>
                                    {isSavingDraft ? <IconRefresh className="animate-spin mr-2" size={18} /> : <span className="mr-2"><IconSave size={18} /></span>} {isSavingDraft ? "Guardando..." : "Guardar borrador sin enviar"}
                                </button>
                                <p className="mt-2 text-xs leading-relaxed text-slate-500">Guarda los cambios y grupos sin enviarlos todavía, por si necesitas añadir más cambios que aún están a la espera de confirmación</p>
                                {hasDraftData && (
                                    <button type="button" onClick={() => setConfirmation({ type: "deleteAll" })} disabled={isDeletingDraft} className="button-press mt-4 w-full inline-flex items-center justify-center px-4 py-2.5 rounded-lg font-medium text-red-600 bg-red-50 border border-red-200 hover:bg-red-100 disabled:opacity-60">
                                        <IconTrash size={18} className="mr-2" /> Borrar todo el borrador
                                    </button>
                                )}
                            </div>
                        </div>

                        <div className="multiple-panel p-5">
                            <div className="w-full sm:max-w-lg ml-auto">
                                <button type="button" onClick={submitAll} disabled={isSubmitting || isValidatingDashboard} aria-disabled={!isMultipleComplete} className={`button-press w-full inline-flex items-center justify-center px-6 py-3 rounded-lg font-medium ${isMultipleComplete ? "save-ready" : "save-incomplete"}`}>
                                    {isSubmitting || isValidatingDashboard ? <IconRefresh className="animate-spin mr-2" /> : <span className="mr-2"><IconSave /></span>} {isValidatingDashboard ? "Validando cuadro..." : "Guardar y enviar todos"}
                                </button>
                            </div>
                        </div>
                    </div>

                    {confirmation && (
                        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                            <div className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6 text-center animate-fade-in">
                                <div className={`w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-4 ${confirmation.type === "send" ? "bg-green-100 text-green-600" : "bg-red-100 text-red-500"}`}>
                                    {confirmation.type === "send" ? <IconSave size={28} /> : <IconAlert size={28} />}
                                </div>
                                <h3 className="text-lg font-bold text-slate-800 mb-2">
                                    {confirmation.type === "deleteAll"
                                        ? "¿Borrar todo el borrador?"
                                        : (confirmation.type === "delete"
                                            ? "¿Eliminar este grupo?"
                                            : (confirmation.type === "send" ? "Confirma el envío" : "¿Salir sin guardar?"))}
                                </h3>
                                {confirmation.type === "send" ? (
                                    <div className="mb-6">
                                        <p className="text-sm text-slate-500">Se procesarán:</p>
                                        <p className="mt-3 text-lg font-bold text-keralty-blue">{confirmation.groups} grupo(s) · {confirmation.changes} cambio(s)</p>
                                    </div>
                                ) : (
                                    <p className="text-sm text-slate-500 mb-6">
                                        {confirmation.type === "deleteAll"
                                            ? "Se eliminarán todos los grupos y cambios del borrador actual. Esta acción no se puede deshacer."
                                            : (confirmation.type === "delete"
                                                ? "¿Estás seguro de que deseas eliminar este grupo? Los cambios incluidos se quitarán de la lista."
                                                : "Los cambios no se han guardado. Si continúas, se perderán las selecciones y los grupos actuales.")}
                                    </p>
                                )}
                                {confirmation.type === "send" ? (
                                    <div className="flex flex-col-reverse sm:flex-row gap-3">
                                        <button type="button" onClick={() => setConfirmation(null)} className="button-press flex-1 py-2.5 bg-slate-100 text-slate-700 rounded-lg font-medium hover:bg-slate-200">Seguir editando</button>
                                        <button type="button" onClick={confirmPendingAction} className="button-press flex-1 py-2.5 bg-keralty-green text-white rounded-lg font-medium hover:opacity-90">Confirmar y enviar</button>
                                    </div>
                                ) : (
                                    <div className="flex flex-col gap-3">
                                        {confirmation.type === "back" && (
                                            <button type="button" onClick={saveDraftAndLeave} disabled={isSavingDraft} className="button-press w-full py-2.5 px-3 bg-keralty-green text-white rounded-lg font-medium hover:opacity-90 disabled:opacity-60">
                                                {isSavingDraft ? "Guardando..." : "Guardar Borrador y salir"}
                                            </button>
                                        )}
                                        <div className="flex gap-3">
                                            <button type="button" onClick={() => setConfirmation(null)} className="button-press flex-1 py-2.5 bg-slate-100 text-slate-700 rounded-lg font-medium hover:bg-slate-200">{confirmation.type === "deleteAll" ? "Cancelar" : "Quedarse aquí"}</button>
                                            <button type="button" onClick={confirmPendingAction} disabled={isDeletingDraft} className="button-press flex-1 py-2.5 bg-red-500 text-white rounded-lg font-medium hover:bg-red-600 disabled:opacity-60">
                                                {confirmation.type === "deleteAll" ? (isDeletingDraft ? "Borrando..." : "Confirmar y borrar") : (confirmation.type === "delete" ? "Sí, eliminar" : "Salir sin guardar")}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </section>
            );
        };

        const HistorySection = ({ history, isLoading, show, onToggle, selectedIds, onSelectIds, onRequestDelete, motionEnabled }) => {
            const [expandedDates, setExpandedDates] = useState({});
            const AnimatePresence = motionEnabled && window.Motion ? window.Motion.AnimatePresence : null;

            useEffect(() => {
                if (!show) setExpandedDates({});
            }, [show]);

            const dateGroups = history.reduce((groups, entry) => {
                const key = entry.fechaRegistro || "Sin fecha";
                if (!groups[key]) groups[key] = [];
                groups[key].push(entry);
                return groups;
            }, {});
            const orderedDates = Object.keys(dateGroups);
            const allSelected = history.length > 0 && history.every(entry => selectedIds.includes(entry.rowId));
            const setChecked = (event, ids) => {
                event.stopPropagation();
                onSelectIds(ids, event.target.checked);
            };

            const renderEntry = (entry) => (
                <div key={entry.rowId} className={`px-4 py-3 flex items-start gap-3 ${selectedIds.includes(entry.rowId) ? "bg-blue-50/60" : "bg-white"}`}>
                    <input
                        type="checkbox"
                        checked={selectedIds.includes(entry.rowId)}
                        onChange={(event) => onSelectIds([entry.rowId], event.target.checked)}
                        className="mt-1 w-4 h-4 text-keralty-blue rounded border-slate-300 focus:ring-keralty-blue cursor-pointer"
                    />
                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-5 gap-1 sm:gap-3 text-sm">
                        <span className="font-semibold text-slate-800">{entry.fecha}</span>
                        <span className="sm:col-span-2 text-keralty-blue font-medium">{entry.persona}</span>
                        <span className="text-slate-600">{formatShiftLabel(entry.jornada)}</span>
                        <span className="text-slate-500">{entry.sala}</span>
                    </div>
                    <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-keralty-green text-white">{entry.estado}</span>
                </div>
            );

            return (
                <section>
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
                        <h3 className="text-lg font-bold text-keralty-blue flex items-center"><span className="text-keralty-green mr-2"><IconClock /></span> Registro de Cambios de Turnos</h3>
                        <button type="button" onClick={onToggle} className="button-press inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-medium text-keralty-blue bg-white border border-slate-200 hover:bg-blue-50">
                            {show ? "Ocultar Registro de Cambios" : "Mostrar Registro de Cambios"}
                        </button>
                    </div>

                    {show && (
                        <MotionView enabled={motionEnabled} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
                            {isLoading ? (
                                <div className="bg-white shadow-sm rounded-lg border border-slate-200 p-8 text-center text-slate-600">
                                    <div className="loading-dots mb-3"><span></span><span></span><span></span></div>
                                    <p className="text-sm font-medium">Un momento, se están cargando tus cambios</p>
                                </div>
                            ) : history.length === 0 ? (
                                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-slate-500">No tienes turnos pendientes a futuro solicitados por ti.</div>
                            ) : (
                                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                                    <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                                        <label className="flex items-center text-sm font-medium text-slate-700 cursor-pointer">
                                            <input type="checkbox" checked={allSelected} onChange={(event) => onSelectIds(history.map(entry => entry.rowId), event.target.checked)} className="mr-3 w-4 h-4 text-keralty-blue rounded border-slate-300 focus:ring-keralty-blue cursor-pointer" />
                                            Seleccionar todos
                                        </label>
                                        <span className="text-xs text-slate-500">{history.length} cambio(s)</span>
                                    </div>

                                    <div className="divide-y divide-slate-200">
                                        {orderedDates.map(dateKey => {
                                            const entries = dateGroups[dateKey];
                                            const dateIds = entries.map(entry => entry.rowId);
                                            const dateSelected = dateIds.every(id => selectedIds.includes(id));
                                            const isExpanded = Boolean(expandedDates[dateKey]);
                                            const multipleEntries = entries.filter(entry => entry.modo === "multiple" || entry.grupoId);
                                            const individualEntries = entries.filter(entry => !(entry.modo === "multiple" || entry.grupoId));
                                            const multipleGroups = multipleEntries.reduce((groups, entry) => {
                                                const key = entry.grupoId || "multiple-" + dateKey;
                                                if (!groups[key]) groups[key] = [];
                                                groups[key].push(entry);
                                                return groups;
                                            }, {});

                                            return (
                                                <div key={dateKey}>
                                                    <div className="p-4 bg-white flex items-center gap-3">
                                                        <input type="checkbox" checked={dateSelected} onChange={(event) => setChecked(event, dateIds)} aria-label={"Seleccionar todos los cambios enviados el " + dateKey} className="w-4 h-4 text-keralty-blue rounded border-slate-300 focus:ring-keralty-blue cursor-pointer" />
                                                        <button type="button" onClick={() => setExpandedDates(current => ({ ...current, [dateKey]: !isExpanded }))} className="button-press flex-1 flex items-center justify-between text-left">
                                                            <span className="font-semibold text-keralty-blue">Cambios enviados el día {dateKey}</span>
                                                            <span className={`text-slate-400 transition-transform ${isExpanded ? "rotate-180" : ""}`}><IconChevronDown /></span>
                                                        </button>
                                                    </div>

                                                    {isExpanded && (
                                                        <div className="border-t border-slate-100 bg-slate-50 p-3 space-y-3">
                                                            {individualEntries.length > 0 && (
                                                                <div className="border border-slate-200 rounded-lg overflow-hidden">
                                                                    <div className="px-4 py-2 bg-slate-100 text-xs font-bold text-slate-600">Cambios individuales</div>
                                                                    <div className="divide-y divide-slate-100">{individualEntries.map(renderEntry)}</div>
                                                                </div>
                                                            )}
                                                            {Object.entries(multipleGroups).map(([groupId, groupEntries], groupIndex) => {
                                                                const groupIds = groupEntries.map(entry => entry.rowId);
                                                                const groupSelected = groupIds.every(id => selectedIds.includes(id));
                                                                return (
                                                                    <div key={groupId} className="border border-blue-200 rounded-lg overflow-hidden">
                                                                        <div className="px-4 py-2.5 bg-blue-50 flex items-center gap-3">
                                                                            <input type="checkbox" checked={groupSelected} onChange={(event) => setChecked(event, groupIds)} aria-label={"Seleccionar todo el grupo múltiple " + (groupIndex + 1)} className="w-4 h-4 text-keralty-blue rounded border-slate-300 focus:ring-keralty-blue cursor-pointer" />
                                                                            <span className="text-xs font-bold text-keralty-blue">Grupo de Cambios Múltiples #{groupIndex + 1}</span>
                                                                        </div>
                                                                        <div className="divide-y divide-slate-100">{groupEntries.map(renderEntry)}</div>
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {selectedIds.length > 0 && (
                                        <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end">
                                            <button type="button" onClick={onRequestDelete} className="button-press flex justify-center items-center px-4 py-2.5 bg-red-500 text-white rounded-lg hover:bg-red-600 shadow-sm font-medium w-full md:w-auto">
                                                <IconTrash size={18} className="mr-2" /> Eliminar {selectedIds.length} cambio(s)
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </MotionView>
                    )}
                </section>
            );
        };

        const SwapForm = ({setToast}) => {
            const [date,setDate]=useState(""),[options,setOptions]=useState([]),[first,setFirst]=useState(""),[second,setSecond]=useState("");
            const [preview,setPreview]=useState(null),[operationId,setOperationId]=useState(""),[busy,setBusy]=useState(false);
            const requestNo=useRef(0);
            const left=options.find(o=>o.key===first),right=options.find(o=>o.key===second);
            const describe=o=>o.journey+(o.kind==="room"?" · Sala "+o.code+" · "+(/^[A-E]$/.test(o.code)?"Puente Aranda":"Clínica Colombia"):"");
            const load=async value=>{
                const seq=++requestNo.current;setDate(value);setPreview(null);setFirst("");setSecond("");setOptions([]);
                if(!value)return;
                setBusy(true);
                try{
                    const r=await backendPost({action:"swapChoices",date:value});
                    if(seq!==requestNo.current)return;
                    if(r.status!=="success")throw Error(r.message);setOptions(r.options);
                }catch(e){if(seq===requestNo.current)setToast({message:e.message,type:"error"});}
                finally{if(seq===requestNo.current)setBusy(false);}
            };
            const compatible=o=>left && left.personId!==o.personId && o.slots.join()===left.slots.join() &&
                !(left.kind===o.kind && left.code===o.code) && [["room","availability"],["night","nightAvailability"],["extended"]].some(types=>types.includes(o.kind)&&types.includes(left.kind));
            const run=async confirm=>{
                if(busy || !left || !right)return;
                setBusy(true);
                const id=confirm?operationId:crypto.randomUUID();
                try {
                    const r=await backendPost({action:confirm?"submitSwap":"previewSwap",date,first,second,operationId:id,confirmed:confirm,expectedState:confirm?preview.expectedState:""});
                    if(r.status!=="success")throw Error(r.message || "No se confirmó el intercambio.");
                    if(confirm){setPreview(null);setToast({message:"Intercambio guardado correctamente.",type:"success"});await load(date);}
                    else{setOperationId(id);setPreview(r.changes[0]);}
                }catch(e){setToast({message:e.message,type:"error"});}finally{setBusy(false);}
            };
            return <section className="space-y-3" aria-label="Intercambio de turnos">
                <label className="block">Fecha <input className="block px-2 py-2 border rounded" type="date" value={date} onChange={e=>load(e.target.value)} disabled={busy}/></label>
                <label className="block">Médico y turno inicial <select className="block w-full border p-2 rounded" disabled={busy||!options.length} value={first} onChange={e=>{setFirst(e.target.value);setSecond("");setPreview(null);}}>
                    <option value="">Selecciona la asignación</option>{options.map(o=><option key={o.key} value={o.key}>{o.doctor} · {describe(o)}</option>)}</select></label>
                <label className="block">Médico y turno para intercambiar <select className="block w-full border p-2 rounded" value={second} disabled={busy||!left} onChange={e=>{setSecond(e.target.value);setPreview(null);}}>
                    <option value="">Selecciona una asignación compatible</option>{options.filter(compatible).map(o=><option key={o.key} value={o.key}>{o.doctor} · {describe(o)}</option>)}</select></label>
                {preview && left && right && <div aria-live="polite" className="p-3 border rounded bg-white"><p>{date}</p>
                    <h3 className="font-bold">ANTES DEL INTERCAMBIO</h3><p>{left.doctor} · {describe(left)}</p><p>{right.doctor} · {describe(right)}</p>
                    <h3 className="font-bold mt-2">DESPUÉS DEL INTERCAMBIO</h3><p>{left.doctor} · {describe(right)}</p><p>{right.doctor} · {describe(left)}</p></div>}
                <button type="button" disabled={busy||!right} className="rounded bg-keralty-blue px-3 py-2 text-white disabled:opacity-50" onClick={()=>run(!!preview)}>{busy?"Validando…":preview?"CONFIRMAR INTERCAMBIO":"VER INTERCAMBIO"}</button>
            </section>;
        };

        const App = () => {
            const [swapMode,setSwapMode]=useState(false);
            // Play the welcome animation once per page load, independently of API latency.
            const [showSplash, setShowSplash] = useState(true);
            const [fadeSplash, setFadeSplash] = useState(false);
            const [splashReady, setSplashReady] = useState(false);

            const [user, setUser] = useState(null);
            const [isLoggingIn, setIsLoggingIn] = useState(false);
            const [authMode, setAuthMode] = useState('login');
            const [formData, setFormData] = useState({ name: '', email: '', phone: '', password: '', confirmPassword: '' });
            const [showPasswordModal, setShowPasswordModal] = useState(false);
            const [passwordData, setPasswordData] = useState({ old: '', new: '', confirm: '' });
            const [showEmailLogin, setShowEmailLogin] = useState(false);
            const [googleSignInState, setGoogleSignInState] = useState("idle");
            const googleButtonRef = useRef(null);
            const googleInitializedRef = useRef(false);
            const googleCallbackRef = useRef(null);
            
            const [shifts, setShifts] = useState([{ id: '1', person: '', type: '', date: '', room: '', repeatToOtherDates: false, additionalDates: [] }]);
            const [isSubmitting, setIsSubmitting] = useState(false);
            const [validationError, setValidationError] = useState("");
            const [shiftFieldErrors, setShiftFieldErrors] = useState({});
            const [individualValidationCycle, setIndividualValidationCycle] = useState(0);
            const [individualSubmitSummary, setIndividualSubmitSummary] = useState(null);
            const [dashboardDecision, setDashboardDecision] = useState(null);
            const dashboardDecisionRef = useRef(null);
            const [dashboardPhase, setDashboardPhase] = useState(null);
            const dashboardValidationRef = useRef(null);
            const dashboardSendRef = useRef(null);
            const submissionAttemptRef = useRef(null);
            const dashboardRequest = async (payload, phase) => {
                setDashboardPhase(phase);
                try { return await backendPost(payload); }
                finally { setDashboardPhase(null); }
            };
            const dashboardPreparedRef = useRef(null);
            const [toast, setToast] = useState(null);
            
            // NUEVOS ESTADOS PARA HISTORIAL Y CANCELACIÓN
            const [history, setHistory] = useState([]);
            const [isLoadingHistory, setIsLoadingHistory] = useState(false);
            const [selectedHistory, setSelectedHistory] = useState([]);
            const [showCancelModal, setShowCancelModal] = useState(false);
            const [showLogoutWarning, setShowLogoutWarning] = useState(false);
            const [hasUnsavedMultipleChanges, setHasUnsavedMultipleChanges] = useState(false);
            const [isCancelling, setIsCancelling] = useState(false);
            const [activeView, setActiveView] = useState('home');
            const [batchChanges, setBatchChanges] = useState([]);
            const [batchSessionKey, setBatchSessionKey] = useState(0);
            const [showHistory, setShowHistory] = useState(false);
            const [historyLoaded, setHistoryLoaded] = useState(false);
            const [motionEnabled, setMotionEnabled] = useState(false);

            const [doctorsList, setDoctorsList] = useState([]);
            const [isLoadingDoctors, setIsLoadingDoctors] = useState(true);
            const [isPendingApproval, setIsPendingApproval] = useState(false);
            const doctorsLoadedRef = useRef(false);

            useEffect(() => {
                setShowHistory(false);
                setSelectedHistory([]);
                setShiftFieldErrors({});
                setValidationError("");
            }, [activeView]);
            
            const parseJwt = (token) => { try { return JSON.parse(atob(token.split('.')[1])); } catch (e) { return null; } };

            // ANIMACIÓN DEL SPLASH SCREEN
            useEffect(() => {
                // A failed/slow image must never trap the user on the welcome screen.
                const fallback = setTimeout(() => setSplashReady(true), 1500);
                return () => clearTimeout(fallback);
            }, []);
            useEffect(() => {
                if (!splashReady) return;
                const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                const duration = reduced ? 300 : 1800;
                const timer1 = setTimeout(() => setFadeSplash(true), duration);
                const timer2 = setTimeout(() => setShowSplash(false), duration + (reduced ? 0 : 500));
                return () => { clearTimeout(timer1); clearTimeout(timer2); };
            }, [splashReady]);

            const activateGoogleSignIn = () => setGoogleSignInState("loading");

            useEffect(() => {
                if (user || googleSignInState !== "loading") return;
                let disposed = false;
                const fail = () => {
                    if (disposed) return;
                    if (!window.google?.accounts?.id) document.getElementById("google-gsi-client")?.remove();
                    setGoogleSignInState("idle");
                    setToast({ message: "No fue posible cargar el acceso con Google. Puedes reintentar o ingresar con tu correo.", type: "error" });
                };
                const render = () => {
                    if (disposed) return;
                    try {
                        const api = window.google?.accounts?.id;
                        const container = googleButtonRef.current;
                        if (!api || !container) return fail();
                        if (!googleInitializedRef.current) {
                            api.initialize({ client_id: GOOGLE_CLIENT_ID, callback: response => googleCallbackRef.current?.(response) });
                            googleInitializedRef.current = true;
                        }
                        container.replaceChildren();
                        api.renderButton(container, { theme: "outline", size: "large", width: Math.min(container.clientWidth || 300, 400), shape: "rectangular" });
                        setGoogleSignInState("ready");
                    } catch { fail(); }
                };
                let script = document.getElementById("google-gsi-client");
                let timer;
                if (window.google?.accounts?.id) {
                    render();
                } else {
                    if (!script) {
                        script = document.createElement("script");
                        script.id = "google-gsi-client";
                        script.src = "https://accounts.google.com/gsi/client";
                        script.async = true;
                        document.body.appendChild(script);
                    }
                    script.addEventListener("load", render);
                    script.addEventListener("error", fail);
                    timer = window.setTimeout(fail, 15000);
                }
                return () => {
                    disposed = true;
                    window.clearTimeout(timer);
                    script?.removeEventListener("load", render);
                    script?.removeEventListener("error", fail);
                };
            }, [user, googleSignInState]);

            useEffect(() => {
                if (!user) return;
                let disposed = false;
                let inFlight = false;
                let lastLoadedAt = 0;
                const loadDoctors = async () => {
                    if (inFlight || Date.now() - lastLoadedAt < 60000) return;
                    inFlight = true;
                    if (!doctorsLoadedRef.current) setIsLoadingDoctors(true);
                    try {
                        const result = await backendGet({ action: "getDoctors" });
                        if (disposed) return;
                        if (result.status === "success" && Array.isArray(result.data)) {
                            setDoctorsList(result.data);
                            doctorsLoadedRef.current = true;
                            lastLoadedAt = Date.now();
                        }
                        else throw new Error(result.message);
                    } catch (error) {
                        if (disposed) return;
                        if (!doctorsLoadedRef.current) {
                            setToast({ message: "No se pudo cargar Setup_Medicos. Reintenta antes de registrar cambios.", type: "error" });
                        }
                    } finally {
                        inFlight = false;
                        if (!disposed) setIsLoadingDoctors(false);
                    }
                };
                const timer = window.setTimeout(loadDoctors, 0);
                window.addEventListener("focus", loadDoctors);
                return () => {
                    disposed = true;
                    doctorsLoadedRef.current = false;
                    window.clearTimeout(timer);
                    window.removeEventListener("focus", loadDoctors);
                };
            }, [user]);

            useEffect(() => {
                if (!user || motionEnabled) return;
                if (window.Motion && window.Motion.motion) {
                    setMotionEnabled(true);
                    return;
                }
                const existing = document.getElementById('turnosync-motion');
                if (existing) return;
                const script = document.createElement('script');
                script.id = 'turnosync-motion';
                script.src = 'https://cdn.jsdelivr.net/npm/framer-motion@11.11.17/dist/framer-motion.js';
                script.async = true;
                script.onload = () => {
                    if (window.Motion && window.Motion.motion) setMotionEnabled(true);
                };
                document.body.appendChild(script);
            }, [user, motionEnabled]);

            // El historial se solicita únicamente al abrir su sección.
            const loadHistoryFromDB = async () => {
                if (!user) return;
                setIsLoadingHistory(true);
                try {
                    const result = await backendGet({ action: "getHistory", email: user.email });
                    if (result.status === 'success') {
                        setHistory(result.data);
                    }
                } catch (err) {
                    console.error("Error cargando historial", err);
                } finally {
                    setHistoryLoaded(true);
                    setIsLoadingHistory(false);
                }
            };

            const handleHistoryToggle = () => {
                if (showHistory) {
                    setShowHistory(false);
                    return;
                }
                setShowHistory(true);
                if (!historyLoaded) loadHistoryFromDB();
            };

            const handleGoogleResponse = async (response) => {
                setIsLoggingIn(true);
                try {
                    const payload = parseJwt(response.credential);
                    if (payload && payload.email) {
                        const result = await backendPost({action:'googleAuth',credential:response.credential});

                        if (result.status === 'success') {
                            sessionToken = result.session;
                        setUser(result.user);
                        } else if (result.status === 'pending' || (result.message && result.message.includes('pendiente'))) {
                            setIsPendingApproval(true);
                            if (window.google) window.google.accounts.id.disableAutoSelect();
                        } else {
                            setToast({ message: result.message || "No autorizado.", type: "warning" });
                            if (window.google) window.google.accounts.id.disableAutoSelect();
                        }
                    } else {
                        setToast({ message: "No se pudo extraer la información de Google.", type: "error" });
                    }
                } catch (error) { 
                    setToast({ message: "Error de conexión con el servidor.", type: "error" });
                } finally { 
                    setIsLoggingIn(false); 
                }
            };

            const handleEmailLogin = async (e) => {
                e.preventDefault();
                setIsLoggingIn(true);
                try {
                    const params = new URLSearchParams({
                        action: 'login',
                        email: formData.email,
                        password: formData.password
                    });
                    const result = await backendPost(Object.fromEntries(params));

                    if (result.status === 'success') {
                        sessionToken = result.session;
                        setUser(result.user);
                    } else if (result.status === 'pending' || (result.message && result.message.includes('pendiente'))) {
                        setIsPendingApproval(true);
                    } else {
                        setToast({ message: result.message || "Credenciales incorrectas.", type: "error" });
                    }
                } catch (error) {
                    setToast({ message: "Error de conexión con el servidor.", type: "error" });
                } finally {
                    setIsLoggingIn(false);
                }
            };

            const handleResetPassword = async (e) => {
                e.preventDefault();
                setIsLoggingIn(true);
                try {
                    const params = new URLSearchParams({ action: 'resetPassword', email: formData.email });
                    const result = await backendGet(params);

                    if (result.status === 'success') {
                        setToast({ message: "Se ha enviado una nueva contraseña a tu correo.", type: "success" });
                        setAuthMode('login');
                        setShowEmailLogin(false);
                        setFormData({ name: '', email: '', phone: '', password: '', confirmPassword: '' });
                    } else {
                        setToast({ message: result.message || "Error al restablecer contraseña.", type: "error" });
                    }
                } catch (error) {
                    setToast({ message: "Error de conexión con el servidor.", type: "error" });
                } finally {
                    setIsLoggingIn(false);
                }
            };

            const handleRegister = async (e) => {
                e.preventDefault();
                if (formData.password !== formData.confirmPassword) {
                    return setToast({ message: "Las contraseñas no coinciden.", type: "error" });
                }
                setIsLoggingIn(true);
                try {
                    const params = new URLSearchParams({
                        action: 'register',
                        name: formData.name,
                        email: formData.email,
                        phone: formData.phone,
                        password: formData.password
                    });
                    const result = await backendGet(params);

                    if (result.status === 'success' || result.status === 'pending') {
                        setIsPendingApproval(true);
                    } else {
                        setToast({ message: result.message || "Error al crear cuenta.", type: "error" });
                    }
                } catch (error) {
                    setToast({ message: "Error de conexión con el servidor.", type: "error" });
                } finally {
                    setIsLoggingIn(false);
                }
            };

            const handleChangePassword = async (e) => {
                e.preventDefault();
                if (passwordData.new !== passwordData.confirm) return setToast({ message: "Las contraseñas nuevas no coinciden.", type: "error" });
                if (passwordData.new.length < 6) return setToast({ message: "La nueva contraseña debe tener al menos 6 caracteres.", type: "error" });
                
                setIsSubmitting(true);
                try {
                    const params = new URLSearchParams({
                        action: 'changePassword',
                        email: user.email,
                        oldPassword: passwordData.old,
                        newPassword: passwordData.new
                    });
                    const result = await backendGet(params);

                    if (result.status === 'success') {
                        setToast({ message: "Contraseña actualizada exitosamente.", type: "success" });
                        setShowPasswordModal(false);
                        setPasswordData({ old: '', new: '', confirm: '' });
                    } else {
                        setToast({ message: result.message || "Error al actualizar contraseña.", type: "error" });
                    }
                } catch (error) {
                    setToast({ message: "Error de conexión con el servidor.", type: "error" });
                } finally {
                    setIsSubmitting(false);
                }
            };

            googleCallbackRef.current = handleGoogleResponse;

            const completeLogout = () => {
                setShowLogoutWarning(false);
                setHasUnsavedMultipleChanges(false);
                void backendPost({action:"logout"}).catch(()=>{});
                sessionToken = "";
                setSwapMode(false);
                setUser(null);
                setGoogleSignInState("idle");
                doctorsLoadedRef.current = false;
                setDoctorsList([]);
                setIsLoadingDoctors(false);
                dashboardPreparedRef.current = null;
                setShifts([{ id: '1', person: '', type: '', date: '', room: '', repeatToOtherDates: false, additionalDates: [] }]);
                setBatchChanges([]);
                setActiveView('home');
                setFormData({ name: '', email: '', phone: '', password: '', confirmPassword: '' });
                setValidationError("");
                setShowEmailLogin(false);
                if (window.google) window.google.accounts.id.disableAutoSelect();
            };

            const handleLogout = () => {
                if (hasUnsavedMultipleChanges) {
                    setShowLogoutWarning(true);
                    return;
                }
                completeLogout();
            };
            const addShift = () => { setValidationError(""); setShifts(current => [...current, { id: Date.now().toString(), person: "", type: "", date: "", room: "", repeatToOtherDates: false, additionalDates: [] }]); };
            const removeShift = (id) => {
                setValidationError("");
                setShiftFieldErrors(current => {
                    const next = { ...current };
                    delete next[id];
                    return next;
                });
                setShifts(current => current.filter(shift => shift.id !== id));
            };
            const updateShift = (id, field, value) => {
                setValidationError("");
                setShiftFieldErrors(current => ({
                    ...current,
                    [id]: { ...(current[id] || {}), [field]: undefined }
                }));
                setShifts(current => current.map(shift => shift.id === id ? { ...shift, [field]: value } : shift));
            };
            const isIndividualComplete = shifts.length > 0 && shifts.every(shift => (
                Object.keys(getShiftFieldErrors(shift)).length === 0 &&
                (isRoomNotRequiredForType(shift.type) || (
                    isRoomAvailableOnDate(shift.room, shift.date) &&
                    !getRoomRestriction(shift.room, shift.date, shift.person, doctorsList)
                ))
            ));

            const askDashboardDecision = (decision) => new Promise(resolve => {
                dashboardDecisionRef.current = resolve;
                setDashboardDecision(decision);
            });

            const finishDashboardDecision = (answer) => {
                const resolve = dashboardDecisionRef.current;
                dashboardDecisionRef.current = null;
                setDashboardDecision(null);
                if (resolve) resolve(answer);
            };

            const buildDashboardChangePayload = (changes, mode, action) => {
                const submissionId = mode + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
                const submittedAt = new Date().toISOString();
                return {
                    action, solicitante: user.name, correoSolicitante: user.email, modo: mode, submissionId,
                    cambios: changes.map((shift, index) => ({
                        changeId: String(index + 1),
                        persona: shift.person,
                        medicoDestino: shift.person,
                        jornada: shift.type,
                        fecha: shift.date,
                        sala: isRoomNotRequiredForType(shift.type) ? "N/A" : shift.room,
                        swap: false,
                        timestamp: submittedAt,
                        modo: mode,
                        grupoId: mode === "multiple" ? submissionId + "::" + (shift.lotId || "grupo") : ""
                    }))
                };
            };

            const validateChangesOnDashboard = (changes, mode = "individual") => {
                if (dashboardValidationRef.current) return dashboardValidationRef.current;
                const operation = performDashboardValidation(changes, mode);
                dashboardValidationRef.current = operation.finally(() => { dashboardValidationRef.current = null; });
                return dashboardValidationRef.current;
            };

            const performDashboardValidation = async (changes, mode) => {
                dashboardPreparedRef.current = null;
                const internalErrors = collectBatchConflicts(changes);
                if (internalErrors.length) {
                    await askDashboardDecision({ title: "Conflicto entre cambios", message: "Revisa todos los conflictos del lote. No admiten excepción por sala libre y no se ha enviado ningún cambio.", errors: internalErrors, cancelLabel: "CORREGIR CAMBIO" });
                    throw new Error("Corrige los conflictos entre los cambios antes de continuar.");
                }
                const signature = JSON.stringify({ changes, mode });
                const pending = submissionAttemptRef.current;
                const payload = pending?.signature === signature
                    ? { ...pending.payload, action: "checkDashboardCollision" }
                    : buildDashboardChangePayload(changes, mode, "checkDashboardCollision");
                // Each answer resolves one specific origin; no request may choose
                // an arbitrary holder or use the signed-in user as its owner.
                for (let attempt = 0; attempt <= changes.length * 2 + 2; attempt += 1) {
                    const result = await dashboardRequest(payload, "validating");
                    const ambiguity = result.code === "AMBIGUOUS_SOURCE_SHIFT" ? result : (result.details?.errors || []).find(error => error.code === "AMBIGUOUS_SOURCE_SHIFT");
                    if (ambiguity?.details?.candidates?.length) {
                        const index = ambiguity.details.changeIndex;
                        const choice = await askDashboardDecision({
                            title: "Selecciona quién cede el turno",
                            message: ambiguity.message + " Fecha: " + payload.cambios[index].fecha,
                            candidates: ambiguity.details.candidates
                        });
                        if (!choice) throw new Error("El cambio no se envió. Puedes seguir editándolo.");
                        payload.cambios[index].medicoOrigen = choice;
                        continue;
                    }
                    if (result.code === "COLLISION" && result.details?.conflicts?.length) {
                        const errors = (result.details.errors || []).filter(error => error.code !== "COLLISION");
                        const conflicts = result.details.conflicts;
                        const allowRoomFree = !errors.length && conflicts.every(conflict => conflict.eligible && conflict.authorizationToken);
                        const selected = await askDashboardDecision({ title: result.message, conflicts, errors, allowRoomFree, selectedIds: [],
                            message: allowRoomFree ? "La app no puede determinar si una sala está libre. Solo autoriza un cruce si verificaste que la sala o el extendido previamente asignado quedó completamente libre, sin procedimientos programados, y el médico no tendrá actividades simultáneas. Confirma cada cambio por separado." : "Este lote contiene cruces o errores que requieren corrección. Revisa todos los detalles indicados. No se guardó ningún cambio y no puedes autorizar este lote mediante sala libre.", cancelLabel: "CORREGIR CAMBIO" });
                        if (!allowRoomFree || !selected || !conflicts.every(conflict => selected.includes(conflict.changeId))) {
                            throw new Error("El lote no se envió. Puedes corregir los cambios.");
                        }
                        conflicts.forEach(conflict => {
                            const change = payload.cambios[conflict.changeIndex];
                            change.expectedState = conflict.expectedState;
                            change.roomFreeAuthorization = { confirmed: true, token: conflict.authorizationToken };
                        });
                        // Re-run every validation, including state, origin and non-collision rules.
                        continue;
                    }
                    if (result.status !== "success") {
                        if (result.details?.errors?.length) await askDashboardDecision({ title: "Revisa los cambios", message: "Se encontraron errores que requieren corrección. No se guardó ningún cambio.", errors: result.details.errors, cancelLabel: "CORREGIR CAMBIO" });
                        throw new Error(result.message || "El cuadro de turnos rechazó el cambio.");
                    }
                    (result.changes || []).forEach((change, index) => {
                        payload.cambios[index].medicoOrigen = change.effectiveOrigin || change.origin;
                        payload.cambios[index].expectedState = change.expectedState;
                    });
                    dashboardPreparedRef.current = { signature: JSON.stringify({ changes, mode }), payload };
                    return result;
                }
                throw new Error("No se pudo identificar un titular único para cada cambio.");
            };

            const sendChangesToBackend = (changes, mode = "individual") => {
                if (dashboardSendRef.current) return dashboardSendRef.current;
                const operation = performDashboardSubmit(changes, mode);
                dashboardSendRef.current = operation.finally(() => { dashboardSendRef.current = null; });
                return dashboardSendRef.current;
            };

            const performDashboardSubmit = async (changes, mode) => {
                const signature = JSON.stringify({ changes, mode });
                if (dashboardPreparedRef.current?.signature !== signature) await validateChangesOnDashboard(changes, mode);
                const payload = { ...dashboardPreparedRef.current.payload, action: "submitShiftChanges" };
                // Keep the exact submission ID after a lost response. The server checks
                // its audit under the document lock before validating or writing again.
                submissionAttemptRef.current = { signature, payload };
                const result = await dashboardRequest(payload, "applying");
                if (result.status !== "success") {
                    dashboardPreparedRef.current = null;
                    if (result.details?.conflicts?.length) {
                        await askDashboardDecision({ title: result.message, conflicts: result.details.conflicts,
                            errors: (result.details.errors || []).filter(error => error.code !== "COLLISION"),
                            message: "El cuadro cambió o la autorización ya no corresponde. No se guardó este lote. Revisa estos cambios y vuelve a validarlos antes de enviar.", cancelLabel: "CORREGIR CAMBIO" });
                    }
                    throw new Error(result.message || "No se pudo guardar.");
                }
                dashboardPreparedRef.current = null;
                submissionAttemptRef.current = null;
                return result;
            };

            const refreshHistoryAfterWrite = () => {
                setHistoryLoaded(false);
                if (showHistory) setTimeout(() => loadHistoryFromDB(), 2000);
            };

            const handleBatchAdd = (change) => {
                setBatchChanges(current => [...current, change].sort((first, second) => first.date.localeCompare(second.date)));
            };

            const handleMultipleBack = () => {
                setHasUnsavedMultipleChanges(false);
                setBatchChanges([]);
                setBatchSessionKey(current => current + 1);
                setActiveView("home");
            };

            const handleRestoreBatchDraft = (restoredChanges) => {
                setBatchChanges(
                    restoredChanges.slice().sort((first, second) => first.date.localeCompare(second.date))
                );
            };

            const handleBatchSubmit = async () => {
                if (batchChanges.length === 0 || batchChanges.some(change => !change.person)) return;
                setIsSubmitting(true);
                try {
                    const draftCutoff = new Date().toISOString();
                    const result = await sendChangesToBackend(batchChanges, "multiple");
                    setToast({ message: batchChanges.length + " solicitud(es) guardada(s) correctamente." + (result.notifications === "queued" ? " Avisos en proceso." : ""), type: "success" });
                    // Cleanup cannot delay confirmation or delete a newer draft.
                    backendPost({ action: "deleteDraft", email: user.email, before: draftCutoff }).catch(draftError => console.warn("No se pudo limpiar el borrador remoto", draftError));
                    window.localStorage.removeItem(getMultipleDraftStorageKey(user));
                    setHasUnsavedMultipleChanges(false);
                    setBatchChanges([]);
                    setBatchSessionKey(current => current + 1);
                    refreshHistoryAfterWrite();
                } catch (error) {
                    setToast({ message: error.message || "Error al guardar los cambios múltiples.", type: "error" });
                } finally {
                    setIsSubmitting(false);
                }
            };

            const handleSubmit = async () => {
                const errorsByShift = {};
                shifts.forEach(shift => {
                    const errors = getShiftFieldErrors(shift);
                    if (shift.room && !isRoomNotRequiredForType(shift.type)) {
                        const restriction = getRoomRestriction(shift.room, shift.date, shift.person, doctorsList);
                        if (restriction || !isRoomAvailableOnDate(shift.room, shift.date)) errors.room = restriction || "La sala no está disponible para esta fecha";
                    }
                    if (Object.keys(errors).length > 0) errorsByShift[shift.id] = errors;
                });

                if (Object.keys(errorsByShift).length > 0) {
                    setShiftFieldErrors(errorsByShift);
                    setIndividualValidationCycle(current => current + 1);
                    setValidationError("Faltan campos por diligenciar en uno o más turnos.");
                    setToast({ message: "Completa todos los campos obligatorios.", type: "error" });
                    scrollToFirstValidationError(document.querySelector(".individual-changes-view"));
                    return;
                }

                const individualShifts = shifts.flatMap(shift => {
                    const dates = [shift.date, ...(shift.repeatToOtherDates ? (shift.additionalDates || []) : [])];
                    return [...new Set(dates)].map(date => ({ ...shift, date }));
                });

                setShiftFieldErrors({});
                setValidationError("");
                setIsSubmitting(true);
                try {
                    await validateChangesOnDashboard(individualShifts, "individual");
                    setIndividualSubmitSummary({ changes: individualShifts });
                } catch (error) {
                    const message = error.message || "El cuadro de turnos rechazo uno de los cambios.";
                    setValidationError(message);
                    setToast({ message, type: "error" });
                } finally {
                    setIsSubmitting(false);
                }
            };

            const confirmIndividualSubmit = async () => {
                if (!individualSubmitSummary || individualSubmitSummary.changes.length === 0) return;
                const individualShifts = individualSubmitSummary.changes;
                setIndividualSubmitSummary(null);
                setIsSubmitting(true);
                try {
                    const result = await sendChangesToBackend(individualShifts, "individual");
                    setToast({ message: individualShifts.length + " solicitud(es) guardada(s) correctamente." + (result.notifications === "queued" ? " Avisos en proceso." : ""), type: "success" });
                    setShifts([{ id: Date.now().toString(), person: "", type: "", date: "", room: "", repeatToOtherDates: false, additionalDates: [] }]);
                    refreshHistoryAfterWrite();
                } catch (error) {
                    setToast({ message: error.message || "Error al guardar.", type: "error" });
                } finally {
                    setIsSubmitting(false);
                }
            };

            // El historial conserva filas independientes; estas acciones solo agrupan la selección visual.
            const handleSelectIds = (rowIds, isChecked) => {
                setSelectedHistory(current => {
                    const next = new Set(current);
                    rowIds.forEach(rowId => {
                        if (isChecked) next.add(rowId);
                        else next.delete(rowId);
                    });
                    return Array.from(next);
                });
            };

            const executeCancel = async () => {
                setIsCancelling(true);
                try {
                    const shiftsToCancel = history.filter(h => selectedHistory.includes(h.rowId));
                    const payload = {
                        action: 'cancelShifts',
                        solicitante: user.name,
                        correoSolicitante: user.email,
                        shifts: shiftsToCancel
                    };
                    
                    const result = await backendPost(payload);
                    if (result.status && result.status !== "success") throw new Error(result.message || "No se pudo cancelar");
                    
                    setToast({ message: "Turno(s) cancelado(s) correctamente.", type: "success" });
                    setShowCancelModal(false);
                    setSelectedHistory([]);
                    refreshHistoryAfterWrite();
                } catch (error) {
                    setToast({ message: error.message || "Error al cancelar los turnos.", type: "error" });
                } finally {
                    setIsCancelling(false);
                }
            };


            const AnimatePresence = motionEnabled && window.Motion ? window.Motion.AnimatePresence : null;
            const requestView = activeView === 'home' ? (
                <MotionView key="home" enabled={motionEnabled} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.24 }}>
                    <DashboardChoices onChoose={setActiveView} />
                </MotionView>
            ) : activeView === 'individual' ? (
                <MotionView key="individual" enabled={motionEnabled} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.24 }}>
                        <section className="individual-changes-view bg-white rounded-2xl shadow-sm border border-slate-200 overflow-visible">
                            <div className="bg-keralty-blue px-6 py-4 flex items-center justify-between rounded-t-xl">
                                <div className="flex items-center"><span className="text-keralty-green mr-2"><IconFileText /></span><h2 className="text-lg font-semibold text-white">Nuevas Solicitudes</h2></div>
                                <button type="button" onClick={() => { setSwapMode(false); setActiveView('home'); }} className="text-sm text-white/90 hover:text-white font-medium">Volver</button>
                            </div>
                            <div className="p-6 bg-slate-50 rounded-b-xl">
                                <label className="block font-bold mb-2"><input type="checkbox" checked={swapMode} onChange={e=>setSwapMode(e.target.checked)}/> ¿Este turno es un intercambio?</label>
                                {swapMode ? <><p className="text-sm mb-3">Intercambia tu sala o turno con otro médico que tenga una asignación compatible en la misma fecha.</p><SwapForm setToast={setToast}/></> : <>
                                {shifts.map((shift, idx) => <ShiftEntry key={shift.id} shift={shift} index={idx} updateShift={updateShift} removeShift={removeShift} doctorsList={doctorsList} isLoadingDoctors={isLoadingDoctors} errors={shiftFieldErrors[shift.id] || {}} validationCycle={individualValidationCycle}/>)}
                                <div className="mt-4 flex flex-col sm:flex-row justify-between items-start sm:items-center space-y-4 sm:space-y-0">
                                    <button onClick={addShift} className="flex items-center text-keralty-blue font-medium px-4 py-2 border border-dashed border-keralty-blue hover:bg-blue-50 rounded-lg justify-center transition-colors"><span className="mr-1"><IconPlus /></span> Agregar otro</button>
                                    <div className="flex flex-col items-end w-full sm:w-auto">
                                        {validationError && <div className="text-red-500 text-sm font-bold mb-2 animate-bounce-short">{validationError}</div>}
                                        <button onClick={handleSubmit} disabled={isSubmitting} aria-disabled={!isIndividualComplete} className={`w-full sm:w-auto flex items-center justify-center px-6 py-3 rounded-xl font-medium transition-all ${isIndividualComplete ? "save-ready" : "save-incomplete"}`}>
                                            {isSubmitting ? <IconRefresh className="animate-spin mr-2" /> : <span className="mr-2"><IconSave /></span>} Guardar y enviar
                                        </button>
                                    </div>
                                </div>
                                </>}
                            </div>
                        </section>


                </MotionView>
            ) : (activeView === 'schedule' || activeView === 'offers') ? (
                <MotionView key="schedule" enabled={motionEnabled} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.24 }}>
                    <ScheduleDashboard key={activeView} offersMode={activeView==="offers"} onBack={() => setActiveView('home')} setToast={setToast} />
                </MotionView>
            ) : (
                <MotionView key="multiple" enabled={motionEnabled} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.24 }}>
                    <MultipleChangesForm
                        doctorsList={doctorsList}
                        isLoadingDoctors={isLoadingDoctors}
                        changes={batchChanges}
                        onAdd={handleBatchAdd}
                        onRemove={(id) => setBatchChanges(current => current.filter(change => change.id !== id))}
                        onRemoveLot={(lotId) => setBatchChanges(current => current.filter(change => change.lotId !== lotId))}
                        onClearAll={() => setBatchChanges([])}
                        onSubmit={handleBatchSubmit}
                        onValidate={(changes) => validateChangesOnDashboard(changes, "multiple")}
                        onRestoreDraft={handleRestoreBatchDraft}
                        onDirtyChange={setHasUnsavedMultipleChanges}
                        ownerEmail={user ? user.email : ""}
                        ownerName={user ? user.name : ""}
                        isSubmitting={isSubmitting}
                        motionEnabled={motionEnabled}
                        onBack={handleMultipleBack}
                        setToast={setToast}
                        resetKey={batchSessionKey}
                    />
                </MotionView>
            );

            // RENDERIZADO DEL SPLASH SCREEN
            if (showSplash) {
                return (
                    <div role="status" aria-label="Iniciando TurnoSync" className={`fixed inset-0 z-[9999] bg-white flex flex-col items-center justify-center transition-opacity duration-500 ease-in-out ${fadeSplash ? 'opacity-0' : 'opacity-100'}`}>
                        <div className="animate-bounce-short">
                            <img width="200" height="80" src="./keralty-logo.gif" alt="TurnoSync" onLoad={() => setSplashReady(true)} onError={() => setSplashReady(true)} className="h-20 object-contain mb-4" />
                        </div>
                        <h1 className="text-4xl font-bold text-keralty-blue animate-fade-in">TurnoSync</h1>
                        <p className="text-slate-500 mt-2 font-medium animate-fade-in" style={{ animationDelay: '0.2s' }}>Gestión de Turnos</p>
                        <div className="mt-10 w-10 h-10 border-4 border-slate-200 border-t-keralty-green rounded-full animate-spin"></div>
                    </div>
                );
            }

            if (isPendingApproval) {
                return (
                    <div className="min-h-screen flex flex-col items-center justify-center p-4 py-8 bg-slate-100">
                        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center border-t-4 border-amber-400 animate-fade-in">
                            <div className="mx-auto w-16 h-16 bg-amber-100 text-amber-500 rounded-full flex items-center justify-center mb-6">
                                <IconClock size={32} />
                            </div>
                            <h2 className="text-2xl font-bold text-slate-800 mb-4">Autorización Pendiente</h2>
                            <p className="text-slate-600 mb-6 leading-relaxed">
                                Tu cuenta ha sido registrada correctamente. <strong className="text-slate-800 block mt-2">Una vez el administrador le dé acceso se le enviará un correo indicando que ya puede entrar.</strong>
                            </p>
                            <button onClick={() => window.location.reload()} className="w-full flex items-center justify-center py-3.5 px-4 rounded-xl shadow-sm text-sm font-medium text-slate-700 bg-slate-50 hover:bg-slate-200 border border-slate-200 transition-colors">
                                <IconRefresh size={18} className="mr-2" /> Recargar página
                            </button>
                        </div>
                    </div>
                );
            }

            if (!user) {
                return (
                    <main className="min-h-screen flex flex-col items-center justify-center p-4 py-8 bg-slate-100">
                        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center border-t-4 border-keralty-green transition-all">
                            <img width="160" height="48" src="./keralty-logo.gif" alt="Keralty" className="h-12 mx-auto mb-6 object-contain" />
                            <h2 className="text-3xl font-bold text-keralty-blue">Ayudantes CUC/PA</h2>
                            <p className="text-slate-500 mt-2 mb-6">Portal de Gestión Cambios de Turno</p>
                            
                            {authMode === 'register' ? (
                                <form onSubmit={handleRegister} className="space-y-4 text-left animate-fade-in">
                                    <h3 className="font-bold text-lg text-slate-700 text-center mb-4">Crear una cuenta nueva</h3>
                                    <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconUser size={16} className="mr-1"/> Nombre completo</label><input required type="text" placeholder="Ej. Juan Pérez" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                    <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconMail size={16} className="mr-1"/> Correo electrónico</label><input required type="email" placeholder="juan@ejemplo.com" value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                    <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconPhone size={16} className="mr-1"/> Teléfono celular</label><input required type="tel" placeholder="300 123 4567" value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                    <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconLock size={16} className="mr-1"/> Contraseña</label><input required minLength="6" type="password" placeholder="••••••••" value={formData.password} onChange={e => setFormData({...formData, password: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                    <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconLock size={16} className="mr-1"/> Confirmar Contraseña</label><input required minLength="6" type="password" placeholder="••••••••" value={formData.confirmPassword} onChange={e => setFormData({...formData, confirmPassword: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                    <button type="submit" disabled={isLoggingIn} className="w-full flex items-center justify-center py-3.5 px-4 rounded-xl shadow-sm text-sm font-medium text-white bg-keralty-green hover:opacity-90 transition-opacity disabled:opacity-70 mt-6">{isLoggingIn ? <IconRefresh className="animate-spin mr-2" /> : null} Crear cuenta e ingresar</button>
                                    <p className="text-sm text-center text-slate-500 mt-4">¿Ya tienes cuenta? <button type="button" onClick={() => { setAuthMode('login'); setFormData({ name: '', email: '', phone: '', password: '', confirmPassword: '' }); setShowEmailLogin(false); }} className="text-keralty-blue font-semibold hover:underline focus:outline-none">Inicia sesión</button></p>
                                </form>
                            ) : authMode === 'forgot' ? (
                                <form onSubmit={handleResetPassword} className="space-y-4 text-left animate-fade-in">
                                    <h3 className="font-bold text-lg text-slate-700 text-center mb-2">Recuperar contraseña</h3>
                                    <p className="text-sm text-slate-500 text-center mb-4">Ingresa tu correo y te enviaremos una contraseña temporal nueva.</p>
                                    <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconMail size={16} className="mr-1"/> Correo electrónico</label><input required type="email" placeholder="correo@ejemplo.com" value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                    <button type="submit" disabled={isLoggingIn} className="w-full flex items-center justify-center py-3.5 px-4 rounded-xl shadow-sm text-sm font-medium text-white bg-amber-500 hover:bg-amber-600 transition-colors disabled:opacity-70 mt-6">{isLoggingIn ? <IconRefresh className="animate-spin mr-2" /> : null} Enviar nueva contraseña</button>
                                    <p className="text-sm text-center text-slate-500 mt-4"><button type="button" onClick={() => { setAuthMode('login'); setFormData({ name: '', email: '', phone: '', password: '', confirmPassword: '' }); setShowEmailLogin(false); }} className="text-keralty-blue font-semibold hover:underline focus:outline-none">Volver al inicio de sesión</button></p>
                                </form>
                            ) : (
                                <div className="space-y-5 animate-fade-in">
                                    <div className="bg-blue-50 p-4 rounded-lg text-sm text-keralty-blue text-left border border-blue-100"><p className="font-semibold mb-1 flex items-center"><IconAlert /> <span className="ml-2">Acceso Restringido</span></p>Inicia sesión para acceder al sistema.</div>
                                    <div className="flex justify-center min-h-[44px]">
                                        {isLoggingIn ? <button disabled className="w-full flex items-center justify-center py-3.5 px-4 rounded-xl shadow-sm text-sm font-medium text-white bg-slate-400"><IconRefresh className="animate-spin mr-2" /> Validando...</button> : (
                                            <div className="w-full flex flex-col items-center gap-2">
                                                <div id="googleSignInDiv" ref={googleButtonRef} className="w-full flex justify-center" />
                                                {googleSignInState === "idle" && <button type="button" onClick={activateGoogleSignIn} className="w-full flex items-center justify-center py-3 px-4 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50">Continuar con Google</button>}
                                                {googleSignInState === "loading" && <span className="inline-flex items-center py-3 text-sm text-slate-500"><IconRefresh className="animate-spin mr-2" /> Cargando acceso de Google...</span>}
                                            </div>
                                        )}
                                    </div>
                                    
                                    {!showEmailLogin ? (
                                        <div className="relative flex items-center py-6 cursor-pointer group" onClick={() => setShowEmailLogin(true)}>
                                            <div className="flex-grow border-t border-slate-200 transition-colors group-hover:border-slate-300"></div>
                                            <span className="flex-shrink-0 mx-4 text-slate-400 text-xs uppercase font-semibold tracking-wider transition-colors group-hover:text-keralty-blue flex items-center">
                                                O con tu correo
                                                <span className="ml-1"><IconChevronDown size={14} /></span>
                                            </span>
                                            <div className="flex-grow border-t border-slate-200 transition-colors group-hover:border-slate-300"></div>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="relative flex items-center py-2">
                                                <div className="flex-grow border-t border-slate-200"></div>
                                                <span className="flex-shrink-0 mx-4 text-slate-400 text-xs uppercase font-semibold tracking-wider">iniciar sesión con correo</span>
                                                <div className="flex-grow border-t border-slate-200"></div>
                                            </div>
                                            <form onSubmit={handleEmailLogin} className="space-y-4 text-left animate-fade-in">
                                                <div><label className="text-sm font-medium text-slate-600 flex items-center"><IconMail size={16} className="mr-1"/> Correo electrónico</label><input required type="email" placeholder="correo@ejemplo.com" value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} className="w-full mt-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" /></div>
                                                <div>
                                                    <div className="flex justify-between items-center mb-1">
                                                        <label className="text-sm font-medium text-slate-600 flex items-center"><IconLock size={16} className="mr-1"/> Contraseña</label>
                                                        <button type="button" onClick={() => { setAuthMode('forgot'); setFormData({ name: '', email: '', phone: '', password: '', confirmPassword: '' }); }} className="text-xs text-keralty-blue font-semibold hover:underline focus:outline-none">¿Olvidaste tu contraseña?</button>
                                                    </div>
                                                    <input required type="password" placeholder="••••••••" value={formData.password} onChange={e => setFormData({...formData, password: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" />
                                                </div>
                                                <button type="submit" disabled={isLoggingIn} className="w-full flex items-center justify-center py-3.5 px-4 rounded-xl shadow-sm text-sm font-medium text-white bg-keralty-blue hover:bg-blue-900 transition-colors disabled:opacity-70">{isLoggingIn ? <IconRefresh className="animate-spin mr-2" /> : null} Ingresar</button>
                                            </form>
                                            <p className="text-sm text-center text-slate-500 mt-4 animate-fade-in">¿No tienes cuenta? <button type="button" onClick={() => { setAuthMode('register'); setFormData({ name: '', email: '', phone: '', password: '', confirmPassword: '' }); setShowEmailLogin(false); }} className="text-keralty-green font-semibold hover:underline focus:outline-none">Regístrate aquí</button></p>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                        {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
                        
                    </main>
                );
            }

            return (
                <div className="pb-10">
                    <header className="bg-white shadow-sm sticky top-0 z-10 border-b-[3px] border-keralty-green">
                        <div className="max-w-5xl mx-auto px-4 py-3 flex justify-between items-center">
                            <div className="flex items-center space-x-4">
                                <img width="112" height="32" src="./keralty-logo.gif" alt="Keralty Logo" className="h-8 object-contain" />
                                <div className="h-8 w-[1px] bg-slate-200 hidden sm:block"></div>
                                <h1 className="text-xl font-bold text-keralty-blue hidden sm:block">Gestión Cambios de Turno</h1>
                            </div>
                            <div className="flex items-center space-x-4">
                                <div className="hidden md:block text-right"><p className="text-sm font-medium text-keralty-blue">{user.name}</p></div>
                                <div className="h-10 w-10 bg-blue-50 text-keralty-blue rounded-full flex items-center justify-center overflow-hidden border border-blue-100">
                                    {user.photoUrl ? <img width="40" height="40" src={user.photoUrl} alt="Perfil" className="w-full h-full object-cover" /> : <IconUserCircle />}
                                </div>
                                {!user.photoUrl && (
                                    <button onClick={() => setShowPasswordModal(true)} title="Cambiar contraseña" className="text-slate-400 hover:text-keralty-blue transition-colors">
                                        <IconKey />
                                    </button>
                                )}
                                <button onClick={handleLogout} title="Cerrar sesión" className="text-slate-400 hover:text-red-600 transition-colors"><IconLogOut /></button>
                            </div>
                        </div>
                    </header>

                    {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

                    {dashboardPhase && <DashboardLoading phase={dashboardPhase} />}

                    {dashboardDecision && (
                        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                            <div role="dialog" aria-modal="true" aria-labelledby="dashboard-decision-title" className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6" style={{ maxHeight: "90dvh", overflowY: "auto" }}>
                                <h3 id="dashboard-decision-title" className="text-lg font-bold text-slate-800 mb-2">{dashboardDecision.title}</h3>
                                <p className="text-sm text-slate-600 mb-5">{dashboardDecision.message}</p>
                                {dashboardDecision.conflicts && <ul className="mb-4 space-y-3" style={{ maxHeight: "40vh", overflowY: "auto" }}>
                                    {dashboardDecision.conflicts.map(conflict => <li key={conflict.changeId} className="rounded-lg border border-slate-200 p-3 text-sm">
                                        <strong className="block">{formatDoctorFullName(conflict.doctor)}</strong>
                                        <span className="block">{conflict.date.split("-").reverse().join("/")} · {(conflict.slots || []).join(" / ").replace("NIGHT", "NOCHE")}</span>
                                        <span className="block text-slate-600">Asignación existente: {(conflict.assignments || []).map(formatCollisionAssignment).join(", ")}</span>
                                        <span className="block text-slate-600">Cambio solicitado: {formatShiftLabel(conflict.requestedJourney)} · {conflict.requestedRoom}</span>
                                        {!conflict.eligible && <span className="block text-red-600">{collisionRestrictionMessage(conflict)}</span>}
                                        {dashboardDecision.allowRoomFree && <label className="mt-2 flex items-start gap-2">
                                            <input type="checkbox" checked={dashboardDecision.selectedIds.includes(conflict.changeId)} onChange={event => {
                                                const checked = event.target.checked;
                                                setDashboardDecision(current => ({ ...current, selectedIds: checked ? [...current.selectedIds, conflict.changeId] : current.selectedIds.filter(id => id !== conflict.changeId) }));
                                            }} />
                                            <span>Verifiqué que la asignación original quedó libre y autorizo este cambio para {formatDoctorFullName(conflict.doctor)}.</span>
                                        </label>}

                                    </li>)}
                                </ul>}
                                {dashboardDecision.errors?.length > 0 && <ul className="mb-3 space-y-3 text-sm text-red-600" style={{ maxHeight: "40vh", overflowY: "auto", overflowWrap: "anywhere" }}>
                                    {dashboardDecision.errors.map((error, index) => <li key={index} className="rounded-lg border border-red-100 p-3">
                                        <strong className="block">{error.details?.date?.split("-").reverse().join("/")} · {error.details?.room} {(error.details?.slots || []).join(" / ")}</strong>
                                        {error.details?.doctor && <span className="block">{formatDoctorFullName(error.details.doctor)} · {error.details.journey}</span>}
                                        <p>{error.message}</p>
                                        {error.details?.doctors && <ul className="mt-2">{error.details.doctors.map((doctor, i) => <li key={i}>• {formatDoctorFullName(doctor)} (cambio {error.details.changeIndices[i] + 1})</li>)}</ul>}
                                    </li>)}
                                </ul>}
                                <div className="flex flex-col gap-3">
                                    {dashboardDecision.candidates?.map(candidate => (
                                        <button type="button" key={candidate.id} onClick={() => finishDashboardDecision(candidate.name)} className="py-2.5 px-3 bg-keralty-blue text-white rounded-lg font-medium">{formatDoctorFullName(candidate.name)}</button>
                                    ))}
                                    {dashboardDecision.allowRoomFree && <button type="button" disabled={dashboardDecision.selectedIds.length !== dashboardDecision.conflicts.length} onClick={() => finishDashboardDecision(dashboardDecision.selectedIds)} className="py-2.5 px-3 bg-keralty-blue text-white rounded-lg font-medium disabled:opacity-60">CONFIRMAR SALA LIBRE Y CONTINUAR</button>}
                                    {dashboardDecision.confirmation && <button type="button" onClick={() => finishDashboardDecision(true)} className="py-2.5 px-3 bg-keralty-blue text-white rounded-lg font-medium">{dashboardDecision.confirmation}</button>}
                                    <button autoFocus type="button" onClick={() => finishDashboardDecision(null)} className="py-2.5 bg-slate-100 text-slate-700 rounded-lg font-medium">{dashboardDecision.cancelLabel || "Cancelar"}</button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Modal para cambiar contraseña */}
                    {showPasswordModal && (
                        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                            <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden animate-fade-in">
                                <div className="bg-keralty-blue px-6 py-4 flex justify-between items-center">
                                    <h3 className="text-white font-semibold flex items-center"><IconKey size={18} className="mr-2"/> Cambiar Contraseña</h3>
                                    <button onClick={() => setShowPasswordModal(false)} className="text-slate-300 hover:text-white text-2xl leading-none">×</button>
                                </div>
                                <form onSubmit={handleChangePassword} className="p-6 space-y-4">
                                    <div>
                                        <label className="text-sm font-medium text-slate-600 block mb-1">Contraseña Actual</label>
                                        <input required type="password" value={passwordData.old} onChange={e => setPasswordData({...passwordData, old: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" />
                                    </div>
                                    <div>
                                        <label className="text-sm font-medium text-slate-600 block mb-1">Nueva Contraseña</label>
                                        <input required minLength="6" type="password" value={passwordData.new} onChange={e => setPasswordData({...passwordData, new: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" />
                                    </div>
                                    <div>
                                        <label className="text-sm font-medium text-slate-600 block mb-1">Confirmar Nueva Contraseña</label>
                                        <input required minLength="6" type="password" value={passwordData.confirm} onChange={e => setPasswordData({...passwordData, confirm: e.target.value})} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-keralty-blue outline-none" />
                                    </div>
                                    <div className="pt-2 flex space-x-3">
                                        <button type="button" onClick={() => setShowPasswordModal(false)} className="flex-1 py-2.5 rounded-lg font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors">Cancelar</button>
                                        <button type="submit" disabled={isSubmitting} className="flex-1 py-2.5 rounded-lg font-medium text-white bg-keralty-green hover:opacity-90 transition-opacity disabled:opacity-70 flex justify-center items-center">
                                            {isSubmitting ? <IconRefresh className="animate-spin h-5 w-5" /> : "Guardar"}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    )}

                    {individualSubmitSummary && (
                        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                            <div className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6 text-center animate-fade-in">
                                <div className="w-14 h-14 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4">
                                    <IconSave size={28} />
                                </div>
                                <h3 className="text-lg font-bold text-slate-800 mb-2">Confirma el envío</h3>
                                <p className="text-sm text-slate-500">Se procesarán:</p>
                                <p className="mt-3 mb-6 text-lg font-bold text-keralty-blue">{individualSubmitSummary.changes.length} cambio(s)</p>
                                <div className="flex flex-col-reverse sm:flex-row gap-3">
                                    <button type="button" onClick={() => setIndividualSubmitSummary(null)} className="button-press flex-1 py-2.5 bg-slate-100 text-slate-700 rounded-lg font-medium hover:bg-slate-200">Seguir editando</button>
                                    <button type="button" onClick={confirmIndividualSubmit} className="button-press flex-1 py-2.5 bg-keralty-green text-white rounded-lg font-medium hover:opacity-90">Confirmar y enviar</button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Advertencia antes de cerrar sesión con cambios múltiples sin guardar */}
                    {showLogoutWarning && (
                        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                            <div className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6 text-center animate-fade-in">
                                <div className="w-14 h-14 bg-amber-100 text-amber-600 rounded-full flex items-center justify-center mx-auto mb-4">
                                    <IconAlert size={28} />
                                </div>
                                <h3 className="text-lg font-bold text-slate-800 mb-2">¿Cerrar sesión sin guardar?</h3>
                                <p className="text-sm text-slate-500 mb-6">Tienes cambios múltiples o grupos que no se han guardado. Si cierras sesión ahora, esas modificaciones se perderán.</p>
                                <div className="flex gap-3">
                                    <button type="button" onClick={() => setShowLogoutWarning(false)} className="button-press flex-1 py-2.5 bg-slate-100 text-slate-700 rounded-lg font-medium hover:bg-slate-200">Seguir editando</button>
                                    <button type="button" onClick={completeLogout} className="button-press flex-1 py-2.5 bg-red-500 text-white rounded-lg font-medium hover:bg-red-600">Cerrar sin guardar</button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Modal Confirmación de Cancelar Turnos */}
                    {showCancelModal && (
                        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                            <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden animate-fade-in p-6 text-center">
                                <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                                    <IconAlert size={32} />
                                </div>
                                <h3 className="text-xl font-bold text-slate-800 mb-2">¿Cancelar {selectedHistory.length} cambio(s)?</h3>
                                <p className="text-sm text-slate-500 mb-6">Se restaurarán las asignaciones anteriores en el cuadro de turnos. Si existe un cambio posterior sobre el mismo turno, primero tendrás que cancelarlo. Al finalizar se notificará la cancelación.</p>
                                <div className="flex space-x-3">
                                    <button onClick={() => setShowCancelModal(false)} disabled={isCancelling} className="flex-1 py-2.5 bg-slate-100 text-slate-700 rounded-xl font-medium hover:bg-slate-200 transition-colors disabled:opacity-50">Mantener</button>
                                    <button onClick={executeCancel} disabled={isCancelling} className="flex-1 py-2.5 bg-red-500 text-white rounded-xl font-medium hover:bg-red-600 transition-colors flex justify-center items-center">
                                        {isCancelling ? <IconRefresh className="animate-spin h-5 w-5" /> : "Sí, cancelar"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    <main className="max-w-5xl mx-auto px-4 mt-8 space-y-8">
                        {AnimatePresence ? <AnimatePresence mode="wait">{requestView}</AnimatePresence> : requestView}
<HistorySection
                            history={history}
                            isLoading={isLoadingHistory}
                            show={showHistory}
                            onToggle={handleHistoryToggle}
                            selectedIds={selectedHistory}
                            onSelectIds={handleSelectIds}
                            onRequestDelete={() => setShowCancelModal(true)}
                            motionEnabled={motionEnabled}
                        />
                    </main>
                    <div className="max-w-5xl mx-auto px-4"><InstallPrompt /></div>
                </div>
            );
        };

        const root = ReactDOM.createRoot(document.getElementById('root'));
        root.render(<App />);
