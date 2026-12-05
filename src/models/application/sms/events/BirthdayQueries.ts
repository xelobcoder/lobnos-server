export class BirthdayQueries {
     static getTodaysBirthdays = `
          SELECT 
               patientid,
               CONCAT(firstname, ' ', COALESCE(middlename, ''), ' ', lastname) as fullname,
               mobile_number,
               whatAppcontact,
               email,
               DATE_FORMAT(dob, '%M %d, %Y') as birthday_date,
               TIMESTAMPDIFF(YEAR, dob, CURDATE()) as current_age
          FROM new_patients
          WHERE 
               DATE_FORMAT(dob, '%m-%d') = DATE_FORMAT(CURDATE(), '%m-%d')
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ))
          ORDER BY firstname
          LIMIT ? OFFSET ?
     `;

     static getTodaysBirthdaysCount = `
          SELECT COUNT(*) as total
          FROM new_patients
          WHERE 
               DATE_FORMAT(dob, '%m-%d') = DATE_FORMAT(CURDATE(), '%m-%d')
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ));
     `;

     static getUpcomingBirthdays = `
          SELECT 
               patientid,
               CONCAT(firstname, ' ', COALESCE(middlename, ''), ' ', lastname) as fullname,
               mobile_number,
               whatAppcontact,
               email,
               DATE_FORMAT(dob, '%M %d, %Y') as birthday_date,
               TIMESTAMPDIFF(YEAR, dob, CURDATE()) as current_age,
               DATEDIFF(
                    DATE_FORMAT(CONCAT(YEAR(CURDATE()), DATE_FORMAT(dob, '-%m-%d')), '%Y-%m-%d'),
                    CURDATE()
               ) as days_until_birthday
          FROM new_patients
          WHERE 
               DATE_FORMAT(dob, '%m-%d') BETWEEN 
                    DATE_FORMAT(CURDATE(), '%m-%d') 
                    AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%m-%d')
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ))
          ORDER BY days_until_birthday
          LIMIT ? OFFSET ?;
     `;

     static getUpcomingBirthdaysCount = `
          SELECT COUNT(*) as total
          FROM new_patients
          WHERE 
               DATE_FORMAT(dob, '%m-%d') BETWEEN 
                    DATE_FORMAT(CURDATE(), '%m-%d') 
                    AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%m-%d')
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ));
     `;

     static getWeekBirthdays = `
          SELECT 
               patientid,
               CONCAT(firstname, ' ', COALESCE(middlename, ''), ' ', lastname) as fullname,
               mobile_number,
               whatAppcontact,
               email,
               DATE_FORMAT(dob, '%M %d, %Y') as birthday_date,
               TIMESTAMPDIFF(YEAR, dob, CURDATE()) as current_age,
               DATEDIFF(
                    DATE_FORMAT(CONCAT(YEAR(CURDATE()), DATE_FORMAT(dob, '-%m-%d')), '%Y-%m-%d'),
                    CURDATE()
               ) as days_until_birthday
          FROM new_patients
          WHERE 
               DATE_FORMAT(dob, '%m-%d') BETWEEN 
                    DATE_FORMAT(CURDATE(), '%m-%d') 
                    AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%m-%d')
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ))
          ORDER BY days_until_birthday
          LIMIT ? OFFSET ?;
     `;

     static getWeekBirthdaysCount = `
          SELECT COUNT(*) as total
          FROM new_patients
          WHERE 
               DATE_FORMAT(dob, '%m-%d') BETWEEN 
                    DATE_FORMAT(CURDATE(), '%m-%d') 
                    AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%m-%d')
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ));
     `;

     static getMonthBirthdays = `
          SELECT 
               patientid,
               CONCAT(firstname, ' ', COALESCE(middlename, ''), ' ', lastname) as fullname,
               mobile_number,
               whatAppcontact,
               email,
               DATE_FORMAT(dob, '%M %d, %Y') as birthday_date,
               TIMESTAMPDIFF(YEAR, dob, CURDATE()) as current_age,
               DATEDIFF(
                    DATE_FORMAT(CONCAT(YEAR(CURDATE()), DATE_FORMAT(dob, '-%m-%d')), '%Y-%m-%d'),
                    CURDATE()
               ) as days_until_birthday
          FROM new_patients
          WHERE 
               dob IS NOT NULL
               AND (
                    DATE_FORMAT(dob, '%m-%d') = DATE_FORMAT(CURDATE(), '%m-%d')
                    OR DATE_FORMAT(dob, '%m-%d') BETWEEN 
                         DATE_FORMAT(CURDATE(), '%m-%d')
                         AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%m-%d')
                    OR (
                         MONTH(dob) = MONTH(CURDATE())
                         AND YEAR(dob) = YEAR(CURDATE())
                    )
               )
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ))
          ORDER BY days_until_birthday
          LIMIT ? OFFSET ?;
     `;

     static getMonthBirthdaysCount = `
          SELECT COUNT(*) as total
          FROM new_patients
          WHERE 
               dob IS NOT NULL
               AND (
                    DATE_FORMAT(dob, '%m-%d') = DATE_FORMAT(CURDATE(), '%m-%d')
                    OR DATE_FORMAT(dob, '%m-%d') BETWEEN 
                         DATE_FORMAT(CURDATE(), '%m-%d')
                         AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 7 DAY), '%m-%d')
                    OR (
                         MONTH(dob) = MONTH(CURDATE())
                         AND YEAR(dob) = YEAR(CURDATE())
                    )
               )
               AND (mobile_number IS NOT NULL OR EXISTS (
                    SELECT 1 FROM patient_phone_contacts
                    WHERE patient_phone_contacts.patient_id = new_patients.patientid
                      AND patient_phone_contacts.phone IS NOT NULL
                      AND TRIM(patient_phone_contacts.phone) <> ''
               ));
     `;
}